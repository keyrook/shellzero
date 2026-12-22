package com.keyrook.shellzero.core

import java.util.Locale

/**
 * Pure OpenSSH `~/.ssh/config` parser supporting `Host`, `HostName`, `User`,
 * `Port`, `ProxyJump` (including explicit `ProxyJump none`), `IdentityFile`,
 * `LocalForward`, `RemoteForward`, and `DynamicForward`.
 *
 * Follows OpenSSH first-match-wins resolution across matching `Host` blocks in
 * source order (including wildcard blocks like `Host *.prod` and `Host *`).
 * Imported port forwards default to `autoStart = false` so importing an untrusted
 * config never silently opens local or remote forwarding ports on connect.
 */
object SshConfigParser {

    data class ParsedHost(
        val alias: String,
        val hostName: String,
        val user: String,
        val port: Int,
        val proxyJump: String,
        val identityFile: String,
        val tunnels: List<SavedTunnelRule>,
    )

    private class MutableBlock(val patterns: List<String>) {
        var hostName: String = ""
        var user: String = ""
        var port: Int = 0
        var proxyJumpSet: Boolean = false
        var proxyJump: String = "" // "" when explicitly set to `none`
        var identityFile: String = ""
        val tunnels: MutableList<SavedTunnelRule> = mutableListOf()
    }

    fun parse(
        text: String,
        storedKeys: List<StoredSshKey> = emptyList(),
        defaultColorHex: String = "#3465CE",
    ): List<SshHostProfile> {
        val parsed = parseEntries(text)
        return parsed.map { entry ->
            val matchedKeyId = matchStoredKeyId(entry.identityFile, storedKeys)
            SshHostProfile(
                label = entry.alias,
                host = entry.hostName,
                port = entry.port,
                user = entry.user,
                keyId = matchedKeyId,
                proxyJump = entry.proxyJump,
                colorHex = defaultColorHex,
                tunnels = entry.tunnels,
            )
        }
    }

    fun parseEntries(text: String): List<ParsedHost> {
        val blocks = mutableListOf<MutableBlock>()
        var current: MutableBlock? = null

        for (rawLine in text.lineSequence()) {
            val line = stripComment(rawLine).trim()
            if (line.isEmpty()) continue
            val (keyRaw, valRaw) = splitKeyValue(line) ?: continue
            val key = keyRaw.lowercase(Locale.ROOT)
            val value = unquote(valRaw.trim())
            if (key == "host") {
                val patterns = tokenizeValues(valRaw)
                if (patterns.isNotEmpty()) {
                    val blk = MutableBlock(patterns)
                    blocks.add(blk)
                    current = blk
                }
                continue
            }
            if (key == "match") {
                current = null
                continue
            }
            val blk = current ?: continue
            when (key) {
                "hostname" -> if (blk.hostName.isEmpty() && value.isNotEmpty()) blk.hostName = value
                "user" -> if (blk.user.isEmpty() && value.isNotEmpty()) blk.user = value
                "port" -> if (blk.port == 0) {
                    val p = value.toIntOrNull()
                    if (p != null && p in 1..65535) blk.port = p
                }
                "proxyjump" -> if (!blk.proxyJumpSet && value.isNotEmpty()) {
                    blk.proxyJumpSet = true
                    blk.proxyJump = if (value.equals("none", ignoreCase = true)) "" else value
                }
                "identityfile" -> if (blk.identityFile.isEmpty() && value.isNotEmpty()) {
                    blk.identityFile = value
                }
                "localforward" -> parseConfigForward("local", valRaw)?.let { blk.tunnels.add(it) }
                "remoteforward" -> parseConfigForward("remote", valRaw)?.let { blk.tunnels.add(it) }
                "dynamicforward" -> parseConfigDynamic(valRaw)?.let { blk.tunnels.add(it) }
            }
        }

        // Collect concrete host aliases in source order.
        val concreteAliases = mutableListOf<String>()
        val seenAliases = HashSet<String>()
        for (blk in blocks) {
            for (pat in blk.patterns) {
                if (pat.isEmpty() || pat.contains('*') || pat.contains('?') || pat.startsWith('!')) {
                    continue
                }
                if (seenAliases.add(pat.lowercase(Locale.ROOT))) {
                    concreteAliases.add(pat)
                }
            }
        }

        // Resolve directives for each concrete alias across all matching blocks in source order (OpenSSH semantics).
        val result = mutableListOf<ParsedHost>()
        for (alias in concreteAliases) {
            var hostName = ""
            var user = ""
            var port = 0
            var proxyJumpSet = false
            var proxyJump = ""
            var identityFile = ""
            val tunnels = mutableListOf<SavedTunnelRule>()

            for (blk in blocks) {
                if (!blockMatchesHost(blk.patterns, alias)) continue
                if (hostName.isEmpty() && blk.hostName.isNotEmpty()) hostName = blk.hostName
                if (user.isEmpty() && blk.user.isNotEmpty()) user = blk.user
                if (port == 0 && blk.port in 1..65535) port = blk.port
                if (!proxyJumpSet && blk.proxyJumpSet) {
                    proxyJumpSet = true
                    proxyJump = blk.proxyJump
                }
                if (identityFile.isEmpty() && blk.identityFile.isNotEmpty()) identityFile = blk.identityFile
                if (blk.tunnels.isNotEmpty()) {
                    for (t in blk.tunnels) {
                        tunnels.add(t.copy(id = java.util.UUID.randomUUID().toString()))
                    }
                }
            }

            val resolvedHost = hostName.ifEmpty { alias }.replace("%h", alias)
            val resolvedPort = if (port in 1..65535) port else 22
            val resolvedUser = user.ifEmpty { "root" }

            result.add(
                ParsedHost(
                    alias = alias,
                    hostName = resolvedHost,
                    user = resolvedUser,
                    port = resolvedPort,
                    proxyJump = proxyJump,
                    identityFile = identityFile,
                    tunnels = tunnels,
                )
            )
        }
        return result
    }

    internal fun blockMatchesHost(patterns: List<String>, host: String): Boolean {
        var positive = false
        for (raw in patterns) {
            if (raw.startsWith('!')) {
                val neg = raw.substring(1)
                if (neg.isNotEmpty() && wildcardMatches(neg, host)) {
                    return false
                }
            } else if (wildcardMatches(raw, host)) {
                positive = true
            }
        }
        return positive
    }

    private fun wildcardMatches(pattern: String, text: String): Boolean {
        val p = pattern.lowercase(Locale.ROOT)
        val t = text.lowercase(Locale.ROOT)
        var pi = 0
        var ti = 0
        var starIdx = -1
        var matchIdx = 0
        while (ti < t.length) {
            when {
                pi < p.length && (p[pi] == '?' || p[pi] == t[ti]) -> {
                    pi++
                    ti++
                }
                pi < p.length && p[pi] == '*' -> {
                    starIdx = pi
                    matchIdx = ti
                    pi++
                }
                starIdx != -1 -> {
                    pi = starIdx + 1
                    matchIdx++
                    ti = matchIdx
                }
                else -> return false
            }
        }
        while (pi < p.length && p[pi] == '*') pi++
        return pi == p.length
    }

    private fun matchStoredKeyId(identityFile: String, storedKeys: List<StoredSshKey>): String {
        if (identityFile.isBlank() || storedKeys.isEmpty()) return ""
        val clean = identityFile.trim().replace('\\', '/')
        val fileName = clean.substringAfterLast('/')
        val baseNoExt = fileName.removeSuffix(".pub").removeSuffix(".pem").removeSuffix(".key")
        return storedKeys.firstOrNull { key ->
            key.name.equals(fileName, ignoreCase = true) ||
                key.name.equals(baseNoExt, ignoreCase = true)
        }?.id.orEmpty()
    }

    private fun parseConfigForward(kind: String, raw: String): SavedTunnelRule? {
        val tokens = tokenizeValues(raw)
        if (tokens.size < 2) return null
        val (bindAddr, bindPort) = splitBindHostPort(tokens[0], allowWildcard = kind == "remote") ?: return null
        val (targetHost, targetPort) = splitTargetHostPort(tokens[1]) ?: return null
        if (kind == "local" && !isLoopback(bindAddr)) return null
        return SavedTunnelRule(
            kind = kind,
            bindAddr = bindAddr,
            bindPort = bindPort,
            targetHost = targetHost,
            targetPort = targetPort,
            autoStart = false, // Never silently auto-open imported tunnels without explicit user action.
        )
    }

    private fun parseConfigDynamic(raw: String): SavedTunnelRule? {
        val tokens = tokenizeValues(raw)
        if (tokens.isEmpty()) return null
        val (bindAddr, bindPort) = splitBindHostPort(tokens[0], allowWildcard = false) ?: return null
        if (!isLoopback(bindAddr)) return null
        return SavedTunnelRule(
            kind = "dynamic",
            bindAddr = bindAddr,
            bindPort = bindPort,
            autoStart = false,
        )
    }

    private fun splitBindHostPort(token: String, allowWildcard: Boolean): Pair<String, Int>? {
        val t = token.trim()
        val directPort = t.toIntOrNull()
        if (directPort != null) {
            return if (directPort in 1..65535) "127.0.0.1" to directPort else null
        }
        val (addrRaw, port) = splitTargetHostPort(t) ?: return null
        val addr = when {
            addrRaw.isEmpty() -> "127.0.0.1"
            addrRaw == "*" -> if (allowWildcard) "0.0.0.0" else return null
            else -> addrRaw
        }
        return addr to port
    }

    private fun splitTargetHostPort(token: String): Pair<String, Int>? {
        val t = token.trim()
        if (t.startsWith("[")) {
            val close = t.indexOf(']')
            if (close <= 1 || close + 2 > t.length || t[close + 1] != ':') return null
            val host = t.substring(1, close)
            val port = t.substring(close + 2).toIntOrNull() ?: return null
            if (port !in 1..65535) return null
            return host to port
        }
        val colon = t.lastIndexOf(':')
        if (colon <= 0) return null
        val host = t.substring(0, colon)
        val port = t.substring(colon + 1).toIntOrNull() ?: return null
        if (host.isEmpty() || port !in 1..65535) return null
        return host to port
    }

    private fun isLoopback(addr: String): Boolean {
        val a = addr.lowercase(Locale.ROOT)
        return a == "127.0.0.1" || a == "::1" || a == "localhost"
    }

    private fun stripComment(line: String): String {
        var inQuote = false
        for (i in line.indices) {
            val c = line[i]
            if (c == '"') inQuote = !inQuote
            else if (c == '#' && !inQuote) return line.substring(0, i)
        }
        return line
    }

    private fun splitKeyValue(line: String): Pair<String, String>? {
        var i = 0
        while (i < line.length && !line[i].isWhitespace() && line[i] != '=') i++
        if (i == 0 || i >= line.length) return null
        val key = line.substring(0, i)
        var j = i
        while (j < line.length && (line[j].isWhitespace() || line[j] == '=')) j++
        if (j >= line.length) return null
        return key to line.substring(j)
    }

    private fun unquote(s: String): String =
        if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) s.substring(1, s.length - 1) else s

    private fun tokenizeValues(raw: String): List<String> {
        val out = mutableListOf<String>()
        val cur = StringBuilder()
        var inQuote = false
        for (ch in raw) {
            when {
                ch == '"' -> inQuote = !inQuote
                ch.isWhitespace() && !inQuote -> {
                    if (cur.isNotEmpty()) {
                        out.add(cur.toString())
                        cur.setLength(0)
                    }
                }
                else -> cur.append(ch)
            }
        }
        if (cur.isNotEmpty()) out.add(cur.toString())
        return out
    }
}
