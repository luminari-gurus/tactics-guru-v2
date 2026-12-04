## 1. Reproduce and repair End Run

- [x] 1.1 Capture both failures against the planning base using the existing End Run browser spec with a held primary lock and a failed first receipt read.
- [x] 1.2 Implement dismissible contention and receipt recovery. Verify cancellation inside the queued callback, receipt reconciliation, known refusal and the browser reproductions.

## 2. Verify the integrated change

- [x] 2.1 Verify Chromium and WebKit discovery and production-preview journeys, including local battle, overworld and unsaved runs. Run the ranked account fixture and verify abandonment without score submission.
- [x] 2.2 Run PR verification and OpenSpec strict validation. Record final source and results in the implementation plan.
