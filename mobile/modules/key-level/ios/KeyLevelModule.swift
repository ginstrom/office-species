import ExpoModulesCore
import Security

/** Whether the system says a key belongs to the Secure Enclave. Reading its attributes asks for no biometrics. */
public class KeyLevelModule: Module {
  public func definition() -> ModuleDefinition {
    Name("KeyLevel")

    Function("read") { (alias: String) -> [String: Any]? in
      let query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrApplicationTag as String: Data(alias.utf8),
        kSecReturnAttributes as String: true
      ]
      var found: CFTypeRef?
      guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess,
            let attributes = found as? [String: Any] else { return nil }
      let token = attributes[kSecAttrTokenID as String] as? String
      return ["level": token == (kSecAttrTokenIDSecureEnclave as String) ? "secure-enclave" : "software"]
    }
  }
}
