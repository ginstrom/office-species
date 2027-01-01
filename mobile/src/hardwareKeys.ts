/**
 * FOR THE KEY ENGINEER (native-12, item 4): delete `os-identity-<pairingId>` and `os-authorize-<pairingId>`.
 *
 * Storage calls this for a pairing that was replaced, forgotten or left half made, and for every one a deleted
 * app left in the iPhone's Keychain. Resolve when a key isn't there. Reject when one couldn't be deleted:
 * storage then keeps the ID and asks again at the next start.
 */
export async function removeHardwareKeys(_pairingId: string): Promise<void> {}
