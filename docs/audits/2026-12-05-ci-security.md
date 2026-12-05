# Targeted CI security review — 2026-12-05

Audited base `d5f18cb340bd2b999645f4d3b51b65618fdb8ce0`.

The pose workflow checks out pull-request code and executes Node scripts. It had no explicit token permissions, kept checkout credentials accessible to subsequent code, and used the platform's default job timeout. It contains no `pull_request_target` event, explicit secrets or interpolation of PR-body shell commands; a privileged exploit was not reproduced. This PR makes least privilege explicit (`contents: read`), disables persisted checkout credentials and limits execution to ten minutes. It does not modify poses, renderers, scores or claims about signer review.

A regression test failed on the original workflow before these changes and now passes. Full `npm test`: 20/20 passed. `npm run check`: all five published poses accepted. See [test output](ci-security-tests.txt), [pose gate](ci-pose-check.txt) and [screenshot of the captured test output](ci-security-tests.png).

This is CI hardening. No real-device graphics test was performed by this review.

While this PR was open, upstream main advanced to `a2d4d8f2855c48a18f6eacb9b069318f8fb16037` and added a stronger, tokenless trusted-base pose-only `desk-check`. This branch was rebased onto it and its regression accepts tokenless jobs as well as read-only checkout jobs. That gate deliberately rejects this infrastructure PR because it edits protected workflow/test/doc paths. The ordinary `check` job must pass; merging infrastructure changes requires maintainer handling of the pose-only gate. This PR does not loosen it.
