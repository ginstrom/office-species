/**
 * May a paired phone answer permission requests in this build? False until the
 * security sign-off in docs/architecture/phone-relay-hosted-code-review.md, which
 * also says how to turn it on. In the source, so that turning it on is a reviewed
 * change that reaches every platform, and nothing on the computer can do it.
 */
export const REMOTE_APPROVALS: boolean = false;
