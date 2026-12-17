"""API Gateway, DynamoDB, and stream adapters for the fictional demo."""

import json
import logging
import os
from base64 import b64decode
from dataclasses import asdict
from functools import cache

import boto3
from botocore.exceptions import ClientError

from .local import request_json
from .service import NOTICE_EVENT_KINDS, StaleVersion, State, deliver, dispatch, versions

logger = logging.getLogger(__name__)
logger.setLevel(logging.INFO)


def string(value):
    return {"S": value}


def number(value):
    return {"N": str(value)}


def item(pk, sk, payload):
    return {"pk": string(pk), "sk": string(sk), "payload": string(json.dumps(payload))}


def decode(record):
    return json.loads(record["payload"]["S"])


STATE_KEY = {"pk": string("DEMO"), "sk": string("STATE")}


def notice_partition(version, itinerary_version):
    base = f"NOTICES#{version}"
    return base if itinerary_version is None else f"{base}#{itinerary_version}"


class DynamoStore:
    def __init__(self, client, table):
        self.client = client
        self.table = table

    def read(self):
        record = self.client.get_item(TableName=self.table, Key=STATE_KEY, ConsistentRead=True).get(
            "Item"
        )
        return State(**decode(record)) if record else State()

    def write(self, before, after, event=None):
        condition = "policy_version = :policy AND itinerary_version = :itinerary"
        if before == State():
            condition = f"attribute_not_exists(pk) OR ({condition})"

        state = item("DEMO", "STATE", asdict(after))
        state.update({key: number(value) for key, value in versions(after).items()})
        writes = [
            {
                "Put": {
                    "TableName": self.table,
                    "Item": state,
                    "ConditionExpression": condition,
                    "ExpressionAttributeValues": {
                        ":policy": number(before.policy_version),
                        ":itinerary": number(before.itinerary_version),
                    },
                }
            }
        ]
        if event:
            record = item("PUBLICATION", f"{event['version']}#{event['itinerary_version']}", event)
            record["kind"] = string(event["kind"])
            writes.append(
                {
                    "Put": {
                        "TableName": self.table,
                        "Item": record,
                        "ConditionExpression": "attribute_not_exists(pk)",
                    }
                }
            )
        try:
            self.client.transact_write_items(TransactItems=writes)
        except ClientError as error:
            if error.response["Error"]["Code"] == "TransactionCanceledException":
                reasons = error.response.get("CancellationReasons", ())
                if self.read() != before or any(
                    reason["Code"] in {"ConditionalCheckFailed", "TransactionConflict"}
                    for reason in reasons
                ):
                    raise StaleVersion(
                        "Policy or itinerary changed. Review the latest simulation."
                    ) from error
            raise

    def notices(self, version, itinerary_version=None):
        pages = self.client.get_paginator("query").paginate(
            TableName=self.table,
            ConsistentRead=True,
            KeyConditionExpression="pk = :partition",
            ExpressionAttributeValues={
                ":partition": string(notice_partition(version, itinerary_version))
            },
        )
        return [decode(record) for page in pages for record in page["Items"]]

    def put_notice(self, notice):
        try:
            self.client.put_item(
                TableName=self.table,
                Item=item(
                    notice_partition(notice["policy_version"], notice.get("itinerary_version")),
                    notice["id"],
                    notice,
                ),
                ConditionExpression="attribute_not_exists(pk)",
            )
        except self.client.exceptions.ConditionalCheckFailedException:
            pass


@cache
def database():
    return DynamoStore(boto3.client("dynamodb"), os.environ["TABLE_NAME"])


def api_handler(event, _context):
    method = event["httpMethod"]
    path = event.get("resource") or event["path"]
    public = method == "GET" and path == "/api/simulation"
    headers = {"Content-Type": "application/json", "Cache-Control": "no-store"}
    if public:
        headers["Access-Control-Allow-Origin"] = "*"

    try:
        body = event.get("body") or "{}"
        if len(body) > 12000:
            raise ValueError("Invalid body length.")
        request = request_json(
            b64decode(body, validate=True) if event.get("isBase64Encoded") else body
        )
    except (TypeError, ValueError):
        status, result = 400, {"error": "Invalid JSON request."}
    else:
        status, result = dispatch(
            database(),
            method,
            path,
            event.get("queryStringParameters") or {},
            request,
            public=public,
        )
    logger.info("method=%s path=%s status=%s", method, path, status)
    return {"statusCode": status, "headers": headers, "body": json.dumps(result)}


def stream_handler(event, _context):
    failures = []
    for record in event["Records"]:
        stream = record["dynamodb"]
        image = stream.get("NewImage", {})
        if (
            record["eventName"] != "INSERT"
            or image.get("kind", {}).get("S") not in NOTICE_EVENT_KINDS
        ):
            continue
        try:
            publication = decode(image)
            deliver(publication, database())
            logger.info(
                "policy_version=%s itinerary_version=%s targets=%s",
                publication["version"],
                publication.get("itinerary_version"),
                len(publication["notices"]),
            )
        except Exception:
            logger.exception("Notification delivery failed.")
            failures.append({"itemIdentifier": stream["SequenceNumber"]})
    return {"batchItemFailures": failures}
