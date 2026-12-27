# Running record

## Runs and reviews

| Date | Step | What |
|---|---|---|
| 2026-12-26 | phone-01 | Engineer sonnet, reviewer opus. Clean after 2 rounds |
| 2026-12-26 | phone-02 | Engineer sonnet, reviewer sonnet. Clean after 2 rounds |
| 2026-12-26 | phone-03 | Engineer sonnet, reviewer sonnet. Clean after 2 rounds |
| 2026-12-26 | phone-04 | Engineer sonnet, reviewer sonnet. Clean after 2 rounds: one blocking test finding and three minor, all fixed in 3d51874. 1477 tests pass, 7 skipped |
| 2026-12-26 | phone-05 | Engineer sonnet, reviewer opus. Clean: 4 blocking and 5 minor, all fixed in 996c002; 1521 tests pass, 7 skipped (run #487) |
| 2026-12-26 | phone-android, stage 2 | Engineer sonnet, reviewer sonnet. Clean after 1 round, small wording and record points fixed; 1694 tests pass, 7 skipped (run #897) |
| 2026-12-26 | phone-11 | Engineer sonnet, reviewer sonnet. Clean after 1 round of fixes |
| 2026-12-26 | phone-12 | Engineer sonnet, reviewer opus. Clean after 1 round |
| 2026-12-26 | phone-13 | Engineer opus, reviewer opus. Clean after 2 rounds: redacted tool names, changed numbers, holds that never ended or ended on a guess |
| 2026-12-26 | phone-16 | Engineer opus, reviewer opus. Clean after 3 rounds. Hook scripts, launchers, the socket and engine settings moved out of the hive ([16-private-files.md](16-private-files.md)). The review found 8 problems, then 3, all fixed. The third round was clean. One way round it is left for a decision: a request for a temp may name any program |
| 2026-12-26 | What the tracks asked of core | Engineer sonnet. Review clean; two non-blocking points fixed: the iPhone pictures got a licence entry of their own, and `ios.home` now also covers Safari before iOS 26 |
| 2026-12-27 | phone-14 | Engineer sonnet, reviewer opus. Clean after 2 rounds: "Deny" turning into "Allow" at large text, marks painting over the action, pinch zoom, clipped clusters. Checked again on the merge in `phone-android`: 2592 tests pass, 7 skipped (run #1555); types, locales, licences, build, smoke and the phone demo pass (runs #1554, #1556 to #1560) |
| 2026-12-27 | phone-15 and overall review | Engineer sonnet, reviewer opus. Clean after 1 round of fixes: 3 blocking (the setup port, the NetBird claim, reset leaving phones paired) and 5 minor |

## Sizes

The design asks for the size of a snapshot with 100 jobs (phone-07). The built phone app's size comes from phone-09.

| Date | What | Bytes |
|---|---|---|
| 2026-12-26 | Snapshot of 100 jobs, each with 8 pieces, 26 events, and Japanese titles and result of 120 characters (phone-07, `test/phone-view.test.cjs`). About 7.8 KB a job; jobs with many more pieces or retries could take it over 1 MB | 776,475 |
| 2026-12-26 | The built phone app, `out/phone`: 30 files, 984 KB on disk. The script is 376 KB (129 KB gzipped) and the Japanese heading font 388 KB (phone-09) | about 1,000,000 |

## Spending

At list price. S3 used $0.04 of the $2 approved for it ([report](../../architecture/phone-spike-s3.md)).

| Date | Step | Run | Expected | Actual | Total so far |
|---|---|---|---|---|---|
| 2026-12-26 | phone-13 | [S3's second run](../../architecture/phone-spike-s3.md#second-run), Haiku 5.5 and GPT-6 Luna | up to $1 | $0.04 | $0.08 with S3 |
| not run | phone-15 | The live approval check, both engines through the real app. Waits for the user's yes | under $0.50, cap $1 | | $0.08 |

## Notes

phone-06 review: changes needed (2 blocking: held refusals locked phones out, ping flood grew memory; 7 minor), fixed in 232543c, verdict clean, 1603 pass / 7 skipped. Open: the reviewer's malformed-input and mutation checks were refused by auto mode and wait on the user.

phone-07 review: changes needed (1 blocking: a need's agent left unredacted; 4 minor, and a phone-03 fault in attention.ts), fixed in 0fc3357 and ad02a38, verdict clean, 1568 pass / 7 skipped. Open: redacting repeated PEM headers is still quadratic (fix before phone-10); phone-09 must reread its stored device ID before acting on `bye: removed`.

phone-10 review: changes needed (3 blocking: phones removed unasked, a code left live unseen, an unsaved off forgotten; 6 minor), fixed in two rounds; engineer sonnet, reviewer opus, clean after 2 rounds, 2179 pass / 7 skipped.
