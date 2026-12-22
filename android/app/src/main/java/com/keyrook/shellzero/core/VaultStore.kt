package com.keyrook.shellzero.core

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class SavedTunnelRule(
    val id: String = UUID.randomUUID().toString(),
    val kind: String, // "local" | "remote" | "dynamic"
    val bindAddr: String = "127.0.0.1",
    val bindPort: Int,
    val targetHost: String = "",
    val targetPort: Int = 0,
    val autoStart: Boolean = true,
)

data class SshHostProfile(
    val id: String = UUID.randomUUID().toString(),
    val label: String,
    val host: String,
    val port: Int = 22,
    val user: String,
    val keyId: String = "",
    val proxyJump: String = "",
    val jumpKeyId: String = "",
    val jumpAuthPassword: Boolean = false,
    val colorHex: String = "#3465CE",
    val tunnels: List<SavedTunnelRule> = emptyList(),
)

data class StoredSshKey(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val keyType: String,
    val fingerprint: String,
    val publicKey: String,
    val encryptedPrivatePem: String, // Base64(IV || AES-GCM ciphertext) via Android Keystore
    val bioProtected: Boolean = false,
    val encrypted: Boolean = false, // True when inner OpenSSH/PEM private key requires a passphrase
)

data class CommandSnippet(
    val id: String = UUID.randomUUID().toString(),
    val name: String,
    val command: String,
    val autoRun: Boolean = true,
)

data class AppSettings(
    val themeId: String = "keyrook-night",
    val accentHex: String = "",
    val fontSizeSp: Float = 12.5f,
    val cursorStyle: String = "block", // block | bar | underline
    val defaultRawMode: Boolean = false,
    val biometricKeyLock: Boolean = false,
    val allowOsc52Clipboard: Boolean = false,
    val privacyScreen: Boolean = false, // WindowManager.LayoutParams.FLAG_SECURE
    val keepScreenOn: Boolean = false,  // WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON
)

/**
 * Local-only vault using Android Keystore AES-256-GCM to protect SSH private keys
 * at rest. Zero cloud sync, zero telemetry, zero password persistence.
 */
class VaultStore(context: Context) {

    private val prefs = context.getSharedPreferences("shellzero_vault_v1", Context.MODE_PRIVATE)

    private fun getOrCreateMasterKey(requireBiometric: Boolean = false): SecretKey {
        val alias = if (requireBiometric) KEY_ALIAS_BIO else KEY_ALIAS
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = ks.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
        if (requireBiometric) {
            builder.setUserAuthenticationRequired(true)
            builder.setInvalidatedByBiometricEnrollment(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
            } else {
                @Suppress("DEPRECATION")
                builder.setUserAuthenticationValidityDurationSeconds(-1)
            }
        }
        gen.init(builder.build())
        return gen.generateKey()
    }

    fun createEncryptCipher(requireBiometric: Boolean): Cipher {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateMasterKey(requireBiometric))
        return cipher
    }

    fun createDecryptCipher(blob: String, requireBiometric: Boolean): Cipher {
        val raw = Base64.decode(blob, Base64.NO_WRAP)
        require(raw.size >= 1 + 12 + 16) { "Corrupted encrypted key blob" }
        val ivLen = raw[0].toInt() and 0xFF
        require(ivLen in 12..16 && raw.size > 1 + ivLen + 16) { "Invalid GCM IV length" }
        val iv = raw.copyOfRange(1, 1 + ivLen)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateMasterKey(requireBiometric), GCMParameterSpec(128, iv))
        return cipher
    }

    fun encryptSecretWithCipher(plaintext: String, cipher: Cipher): String {
        val plainBytes = plaintext.toByteArray(Charsets.UTF_8)
        return try {
            val iv = cipher.iv
            val ct = cipher.doFinal(plainBytes)
            val combined = ByteArray(1 + iv.size + ct.size)
            combined[0] = iv.size.toByte()
            System.arraycopy(iv, 0, combined, 1, iv.size)
            System.arraycopy(ct, 0, combined, 1 + iv.size, ct.size)
            Base64.encodeToString(combined, Base64.NO_WRAP)
        } finally {
            plainBytes.fill(0)
        }
    }

    fun decryptSecretWithCipher(blob: String, cipher: Cipher): String {
        val raw = Base64.decode(blob, Base64.NO_WRAP)
        require(raw.size >= 1 + 12 + 16) { "Corrupted encrypted key blob" }
        val ivLen = raw[0].toInt() and 0xFF
        require(ivLen in 12..16 && raw.size > 1 + ivLen + 16) { "Invalid GCM IV length" }
        val ct = raw.copyOfRange(1 + ivLen, raw.size)
        val plain = cipher.doFinal(ct)
        return try {
            String(plain, Charsets.UTF_8)
        } finally {
            plain.fill(0)
        }
    }

    fun encryptSecret(plaintext: String): String =
        encryptSecretWithCipher(plaintext, createEncryptCipher(requireBiometric = false))

    fun decryptSecret(blob: String): String =
        decryptSecretWithCipher(blob, createDecryptCipher(blob, requireBiometric = false))

    fun isKeyPermanentlyInvalidated(t: Throwable): Boolean {
        var cur: Throwable? = t
        while (cur != null) {
            if (cur is KeyPermanentlyInvalidatedException) return true
            cur = cur.cause
        }
        return false
    }

    // --- Settings ---
    fun loadSettings(): AppSettings {
        val raw = prefs.getString(K_SETTINGS, null) ?: return AppSettings()
        return try {
            val j = JSONObject(raw)
            val rawTheme = j.optString("themeId", "keyrook-night")
            val rawAccent = j.optString("accentHex", "")
            val migratedAccent = if (rawAccent.equals("#296FF2", ignoreCase = true)) "" else rawAccent
            AppSettings(
                themeId = com.keyrook.shellzero.ui.Themes.canonicalId(rawTheme),
                accentHex = migratedAccent,
                fontSizeSp = j.optDouble("fontSizeSp", 12.5).toFloat().coerceIn(8f, 24f),
                cursorStyle = j.optString("cursorStyle", "block"),
                defaultRawMode = j.optBoolean("defaultRawMode", false),
                biometricKeyLock = j.optBoolean("biometricKeyLock", false),
                allowOsc52Clipboard = j.optBoolean("allowOsc52Clipboard", false),
                privacyScreen = j.optBoolean("privacyScreen", false),
                keepScreenOn = j.optBoolean("keepScreenOn", false),
            )
        } catch (_: Throwable) {
            AppSettings()
        }
    }

    fun saveSettings(s: AppSettings) {
        val j = JSONObject()
            .put("themeId", s.themeId)
            .put("accentHex", s.accentHex)
            .put("fontSizeSp", s.fontSizeSp.toDouble())
            .put("cursorStyle", s.cursorStyle)
            .put("defaultRawMode", s.defaultRawMode)
            .put("biometricKeyLock", s.biometricKeyLock)
            .put("allowOsc52Clipboard", s.allowOsc52Clipboard)
            .put("privacyScreen", s.privacyScreen)
            .put("keepScreenOn", s.keepScreenOn)
        prefs.edit().putString(K_SETTINGS, j.toString()).apply()
    }

    // --- SSH Hosts ---
    fun loadHosts(): List<SshHostProfile> {
        val raw = prefs.getString(K_HOSTS, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val j = arr.getJSONObject(i)
                val tArr = j.optJSONArray("tunnels")
                val parsedTunnels = if (tArr != null) {
                    List(tArr.length()) { ti ->
                        val tj = tArr.optJSONObject(ti) ?: JSONObject()
                        SavedTunnelRule(
                            id = tj.optString("id").ifBlank { UUID.randomUUID().toString() },
                            kind = tj.optString("kind", "local"),
                            bindAddr = tj.optString("bindAddr", "127.0.0.1").ifBlank { "127.0.0.1" },
                            bindPort = tj.optInt("bindPort", 0),
                            targetHost = tj.optString("targetHost", ""),
                            targetPort = tj.optInt("targetPort", 0),
                            autoStart = tj.optBoolean("autoStart", true),
                        )
                    }.filter { it.bindPort in 0..65535 }
                } else {
                    emptyList()
                }
                SshHostProfile(
                    id = j.optString("id"),
                    label = j.optString("label"),
                    host = j.optString("host"),
                    port = j.optInt("port", 22),
                    user = j.optString("user"),
                    keyId = j.optString("keyId", ""),
                    proxyJump = j.optString("proxyJump", ""),
                    jumpKeyId = j.optString("jumpKeyId", ""),
                    jumpAuthPassword = j.optBoolean("jumpAuthPassword", false),
                    colorHex = j.optString("colorHex", "#3465CE").let {
                        if (it.equals("#296FF2", ignoreCase = true)) "#3465CE" else it
                    },
                    tunnels = parsedTunnels,
                )
            }
        } catch (_: Throwable) {
            emptyList()
        }
    }

    fun saveHosts(list: List<SshHostProfile>) {
        val arr = JSONArray()
        for (h in list) {
            val tArr = JSONArray()
            for (t in h.tunnels) {
                tArr.put(
                    JSONObject()
                        .put("id", t.id)
                        .put("kind", t.kind)
                        .put("bindAddr", t.bindAddr)
                        .put("bindPort", t.bindPort)
                        .put("targetHost", t.targetHost)
                        .put("targetPort", t.targetPort)
                        .put("autoStart", t.autoStart)
                )
            }
            arr.put(
                JSONObject()
                    .put("id", h.id)
                    .put("label", h.label)
                    .put("host", h.host)
                    .put("port", h.port)
                    .put("user", h.user)
                    .put("keyId", h.keyId)
                    .put("proxyJump", h.proxyJump)
                    .put("jumpKeyId", h.jumpKeyId)
                    .put("jumpAuthPassword", h.jumpAuthPassword)
                    .put("colorHex", h.colorHex)
                    .put("tunnels", tArr)
            )
        }
        prefs.edit().putString(K_HOSTS, arr.toString()).apply()
    }

    // --- SSH Keys (Android Keystore Encrypted) ---
    fun loadKeys(): List<StoredSshKey> {
        val raw = prefs.getString(K_KEYS, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val j = arr.getJSONObject(i)
                StoredSshKey(
                    id = j.optString("id"),
                    name = j.optString("name"),
                    keyType = j.optString("keyType"),
                    fingerprint = j.optString("fingerprint"),
                    publicKey = j.optString("publicKey"),
                    encryptedPrivatePem = j.optString("encryptedPrivatePem"),
                    bioProtected = j.optBoolean("bioProtected", false),
                    encrypted = j.optBoolean("encrypted", false),
                )
            }
        } catch (_: Throwable) {
            emptyList()
        }
    }

    fun saveKeys(list: List<StoredSshKey>) {
        val arr = JSONArray()
        for (k in list) {
            arr.put(
                JSONObject()
                    .put("id", k.id)
                    .put("name", k.name)
                    .put("keyType", k.keyType)
                    .put("fingerprint", k.fingerprint)
                    .put("publicKey", k.publicKey)
                    .put("encryptedPrivatePem", k.encryptedPrivatePem)
                    .put("bioProtected", k.bioProtected)
                    .put("encrypted", k.encrypted)
            )
        }
        prefs.edit().putString(K_KEYS, arr.toString()).apply()
    }

    // --- Snippets ---
    fun loadSnippets(): List<CommandSnippet> {
        val raw = prefs.getString(K_SNIPPETS, null)
        if (raw == null) {
            return defaultSnippets()
        }
        return try {
            val arr = JSONArray(raw)
            List(arr.length()) { i ->
                val j = arr.getJSONObject(i)
                CommandSnippet(
                    id = j.optString("id"),
                    name = j.optString("name"),
                    command = j.optString("command"),
                    autoRun = j.optBoolean("autoRun", true),
                )
            }
        } catch (_: Throwable) {
            defaultSnippets()
        }
    }

    fun saveSnippets(list: List<CommandSnippet>) {
        val arr = JSONArray()
        for (s in list) {
            arr.put(
                JSONObject()
                    .put("id", s.id)
                    .put("name", s.name)
                    .put("command", s.command)
                    .put("autoRun", s.autoRun)
            )
        }
        prefs.edit().putString(K_SNIPPETS, arr.toString()).apply()
    }

    private fun defaultSnippets(): List<CommandSnippet> = listOf(
        CommandSnippet("s1", "System & Disk Info", "uname -a && df -h", true),
        CommandSnippet("s2", "Multilingual Demo", "demo", true),
        CommandSnippet("s3", "Attach tmux", "tmux attach || tmux", true),
        CommandSnippet("s4", "Git Status", "git status -sb", true),
        CommandSnippet("s5", "Docker Containers", "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'", true),
        CommandSnippet("s6", "Kubernetes Pods", "kubectl get pods -A", false),
    )

    companion object {
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val KEY_ALIAS = "shellzero_ssh_vault_aes256_v1"
        private const val KEY_ALIAS_BIO = "shellzero_ssh_vault_bio_aes256_v1"
        private const val K_SETTINGS = "settings"
        private const val K_HOSTS = "ssh_hosts"
        private const val K_KEYS = "ssh_keys"
        private const val K_SNIPPETS = "snippets"
    }
}
