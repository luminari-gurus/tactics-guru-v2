# Keep PR unit deadlines under contention

## Why

Run 53122362397 lost six cases on the first attempt. The identical merge commit passed on the second attempt. Focused passes cannot explain whether a slow journey continued in the next test.

## What Changes

- Compare the attempts and probe asynchronous work after the test deadline.
- Limit competition for expensive journeys, preserve byte comparison and test discovery, and measure the complete PR selection.

## Capabilities

Test tooling only. No game or shipping contract changes.

## Impact

PR Vitest scheduling, the Party harness, the Ember Wastes content check and verification documentation. No new dependencies or budget changes.
