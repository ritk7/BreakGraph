# Winter Hacks demo

Target runtime **2:05**. Internal submission target **Dec 20, 20:00 IST**. The official rules require the video to show use of AWS and run under three minutes. The timeline replay is available in the local build. Use the existing verified AWS deployment for the cloud evidence segment until the updated release is reviewed and deployed. [Event overview](https://www.wemakedevs.org/aws/winter) · [Official rules](https://www.wemakedevs.org/aws/winter/rules)

| Time | Show and say |
| --- | --- |
| 0:00–0:22 | Open on the simulator. “A hostel can change a closure date in one email. Students may have flights they can’t move or nowhere to stay overnight. In 2024, Amherst College reversed a winter housing change after international students raised these concerns.” Briefly show [The Amherst Student’s reporting](https://amherststudent.com/article/winter-break-housing-policy-revised-over-international-student-complaints/). |
| 0:22–0:50 | Open **Replay demo** and start at **Dec 20 closure**. “Moving the closure four days earlier leaves three students with seven uncovered nights. Student C departs Dec 24 and has four uncovered nights.” Point to the four cells in Student C’s row. |
| 0:50–1:14 | Select **Dec 22 closure**. “That leaves one student with two nights uncovered.” Select **Dec 22 + stay**. “A confirmed stay covers Student C’s last two nights. Student F’s dates are still unknown.” Show the two alternative-stay cells and the unresolved status. |
| 1:14–1:35 | Open the [deployed simulator](https://demo.d1q48ypolwoo1.amplifyapp.com/). “The hosted simulator reads the published policy from AWS. An authorized operator reviews messages before publishing.” Use the [operator runbook](AWS-OPERATOR.md) to read Student F’s existing delivered update. |
| 1:35–1:53 | Show the signed inbox’s policy and itinerary versions, the matching CloudWatch stream-consumer log, and the test result. The verified demo deployment previously delivered one update for Student F and kept one receipt when the original event was replayed. |
| 1:53–2:05 | “BreakGraph lets housing teams test a winter closure before a student has to find somewhere to sleep.” |

Return to the simulator and open **Replay demo** again to restart at Dec 20. Replay calculates all three steps from the fictional fixture independently of the published policy. It leaves the live policy, itinerary, and inbox untouched.
