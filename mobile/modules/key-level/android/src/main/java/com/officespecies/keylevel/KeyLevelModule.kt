package com.officespecies.keylevel

import android.os.Build
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.KeyFactory
import java.security.KeyStore
import java.security.PrivateKey

/** Where the system says a key is kept. The biometrics library says "hardware" for every key without asking. */
class KeyLevelModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KeyLevel")

    Function("read") { alias: String ->
      val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
      val key = store.getKey(alias, null) as? PrivateKey ?: return@Function null
      val info = KeyFactory.getInstance(key.algorithm, "AndroidKeyStore").getKeySpec(key, KeyInfo::class.java)
      val level = when {
        // Android 11 says only whether it is in secure hardware, not which: a StrongBox key is "tee" here too.
        Build.VERSION.SDK_INT < Build.VERSION_CODES.S -> if (info.isInsideSecureHardware) "tee" else "software"
        info.securityLevel == KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
        info.securityLevel == KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "tee"
        info.securityLevel == KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
        else -> "unknown"
      }
      mapOf(
        "level" to level,
        "prompt" to info.isUserAuthenticationRequired,
        // 0 or less: asked for on every use.
        "promptSeconds" to info.userAuthenticationValidityDurationSeconds,
        "promptEnforcedByHardware" to info.isUserAuthenticationRequirementEnforcedBySecureHardware,
        "biometricsOnly" to (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && info.userAuthenticationType == KeyProperties.AUTH_BIOMETRIC_STRONG),
        "endsOnEnrollment" to info.isInvalidatedByBiometricEnrollment
      )
    }
  }
}
