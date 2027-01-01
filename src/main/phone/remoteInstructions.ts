/**
 * May a paired phone give instructions in this build? False until phase 4 of
 * docs/implementation-plans/native-phone. Without it nothing else can be granted
 * either: answering permission requests (./remoteApprovals) needs it. In the source,
 * so that turning it on is a reviewed change, and nothing on the computer can do it.
 */
export const REMOTE_INSTRUCTIONS: boolean = false;
