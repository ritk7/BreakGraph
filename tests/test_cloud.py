import json
from dataclasses import replace

import boto3
import pytest
from botocore.stub import Stubber
from breakgraph import cloud
from breakgraph.fixture import dec
from breakgraph.service import MemoryStore, StaleVersion, State, publication_event


@pytest.fixture
def dynamo_client():
    return boto3.client(
        "dynamodb",
        region_name="ap-southeast-2",
        aws_access_key_id="testing",
        aws_secret_access_key="testing",
    )


def test_transaction_conditions_both_versions_and_writes_publication_atomically(dynamo_client):
    before = State()
    after = replace(before, policy_version=2, closure="2026-12-22", expected_notices=2)
    published = publication_event(before, dec(22))
    state_item = {
        "pk": {"S": "DEMO"},
        "sk": {"S": "STATE"},
        "policy_version": {"N": "2"},
        "itinerary_version": {"N": "1"},
        "payload": {
            "S": json.dumps(
                {
                    "closure": "2026-12-22",
                    "policy_version": 2,
                    "itinerary_version": 1,
                    "alternative_confirmed": False,
                    "expected_notices": 2,
                }
            ),
        },
    }
    with Stubber(dynamo_client) as stub:
        stub.add_response(
            "transact_write_items",
            {},
            {
                "TransactItems": [
                    {
                        "Put": {
                            "TableName": "fictional-demo",
                            "Item": state_item,
                            "ConditionExpression": (
                                "attribute_not_exists(pk) OR "
                                "(policy_version = :policy AND itinerary_version = :itinerary)"
                            ),
                            "ExpressionAttributeValues": {
                                ":policy": {"N": "1"},
                                ":itinerary": {"N": "1"},
                            },
                        }
                    },
                    {
                        "Put": {
                            "TableName": "fictional-demo",
                            "Item": {
                                "pk": {"S": "PUBLICATION"},
                                "sk": {"S": "2"},
                                "payload": {"S": json.dumps(published)},
                                "kind": {"S": "policy_published"},
                            },
                            "ConditionExpression": "attribute_not_exists(pk)",
                        }
                    },
                ],
            },
        )
        cloud.DynamoStore(dynamo_client, "fictional-demo").write(before, after, published)
        stub.assert_no_pending_responses()


def test_cloud_store_maps_conditional_failure_to_stale_version(dynamo_client):
    before = State()
    with Stubber(dynamo_client) as stub:
        stub.add_client_error(
            "transact_write_items",
            service_error_code="TransactionCanceledException",
            modeled_fields={"CancellationReasons": [{"Code": "ConditionalCheckFailed"}]},
        )
        stub.add_response("get_item", {})
        with pytest.raises(StaleVersion):
            cloud.DynamoStore(dynamo_client, "fictional-demo").write(
                before, replace(before, itinerary_version=2)
            )


def test_public_simulation_does_not_show_published_notices(monkeypatch):
    store = MemoryStore()
    before = store.read()
    event = publication_event(before, dec(22))
    store.write(before, replace(before, policy_version=2, expected_notices=2), event)
    monkeypatch.setattr(cloud, "database", lambda: store)
    public = cloud.api_handler({"httpMethod": "GET", "path": "/api/simulation"}, None)
    assert public["headers"]["Access-Control-Allow-Origin"] == "*"
    assert json.loads(public["body"])["notices"] == []
    targeted = cloud.api_handler(
        {
            "httpMethod": "GET",
            "path": "/api/updates",
            "queryStringParameters": {"student_id": "F"},
        },
        None,
    )
    assert "Access-Control-Allow-Origin" not in targeted["headers"]
    assert [item["student_id"] for item in json.loads(targeted["body"])["notices"]] == ["F"]


def test_stream_retries_do_not_repeat_already_inserted_notifications(monkeypatch):
    class InterruptedStore(MemoryStore):
        def __init__(self):
            super().__init__()
            self.interrupt = True

        def put_notice(self, notice):
            if notice["student_id"] == "F" and self.interrupt:
                self.interrupt = False
                raise RuntimeError("Simulated transient failure")
            super().put_notice(notice)

    store = InterruptedStore()
    monkeypatch.setattr(cloud, "database", lambda: store)
    notification_event = publication_event(State(), dec(22))
    stream_event = {
        "Records": [
            {"eventName": "MODIFY", "dynamodb": {"SequenceNumber": "10"}},
            {
                "eventName": "INSERT",
                "dynamodb": {
                    "SequenceNumber": "11",
                    "NewImage": {
                        "kind": {"S": "policy_published"},
                        "payload": {"S": json.dumps(notification_event)},
                    },
                },
            },
        ]
    }
    assert cloud.stream_handler(stream_event, None) == {
        "batchItemFailures": [{"itemIdentifier": "11"}],
    }
    assert cloud.stream_handler(stream_event, None) == {"batchItemFailures": []}
    assert store.notices(2) == notification_event["notices"]
