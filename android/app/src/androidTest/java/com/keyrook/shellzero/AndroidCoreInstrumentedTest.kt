package com.keyrook.shellzero

import android.content.Context
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.keyrook.shellzero.core.CoreEngine
import com.keyrook.shellzero.core.CoreEvent
import com.keyrook.shellzero.core.TerminalFrame
import com.keyrook.shellzero.core.VaultStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class AndroidCoreInstrumentedTest {

    private fun appContext(): Context =
        InstrumentationRegistry.getInstrumentation().targetContext

    private fun <T : CoreEvent> awaitEvent(
        queue: LinkedBlockingQueue<CoreEvent>,
        timeoutSec: Long = 15L,
        predicate: (CoreEvent) -> Boolean,
    ): T {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(timeoutSec)
        while (true) {
            val remMs = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
            if (remMs <= 0) {
                throw AssertionError("Timed out waiting for CoreEvent")
            }
            val ev = queue.poll(remMs, TimeUnit.MILLISECONDS)
                ?: throw AssertionError("Timed out waiting for CoreEvent")
            if (predicate(ev)) {
                @Suppress("UNCHECKED_CAST")
                return ev as T
            }
        }
    }

    private fun frameText(frame: TerminalFrame): String =
        frame.grid.joinToString("\n") { row ->
            row.joinToString("") { cell ->
                if (cell.wide == 2 || cell.wide == 3) "" else cell.grapheme.ifEmpty { " " }
            }.trimEnd()
        }

    @Test
    fun coreBootsRunsMultilingualPlaygroundSearchAndFileExport() {
        val ctx = appContext()
        val engine = CoreEngine(ctx)
        val queue = LinkedBlockingQueue<CoreEvent>()
        val listener = object : CoreEngine.Listener {
            override fun onCoreEvent(event: CoreEvent) {
                queue.offer(event)
            }
        }
        engine.addListener(listener)
        try {
            assertTrue("libshellzero_core.so must start cleanly under Android SELinux W^X", engine.ensureStarted())
            val hello = awaitEvent<CoreEvent.HelloOk>(queue) { it is CoreEvent.HelloOk }
            assertEquals("1.1.0", hello.vtVersion)

            engine.openPlayground("pg-test", 48, 20)
            val opened = awaitEvent<CoreEvent.Opened>(queue) { it is CoreEvent.Opened && it.sessionId == "pg-test" }
            assertEquals("playground", opened.kind)

            engine.sendInputText("pg-test", "echo Xin chào Tiếng Việt 中文 🇻🇳\r")
            val frameEv = awaitEvent<CoreEvent.Frame>(queue) {
                it is CoreEvent.Frame &&
                    it.frame.sessionId == "pg-test" &&
                    frameText(it.frame).contains("Tiếng Việt") &&
                    frameText(it.frame).contains("中文")
            }
            val text = frameText(frameEv.frame)
            assertTrue("Expected Vietnamese in frame:\n$text", text.contains("Tiếng Việt"))
            assertTrue("Expected CJK in frame:\n$text", text.contains("中文"))
            assertTrue("Expected flag emoji in frame:\n$text", text.contains("🇻🇳"))

            // Verify scrollback search index 0 is never omitted.
            engine.search("pg-test", "start", "Tiếng Việt")
            val searchEv = awaitEvent<CoreEvent.SearchResult>(queue) {
                it is CoreEvent.SearchResult && it.sessionId == "pg-test"
            }
            assertTrue("Expected at least 1 match", searchEv.total >= 1)
            assertEquals("First match must report selectedIndex=0", 0, searchEv.selectedIndex)

            // Verify FileProvider-backed export_path log export writes a real UTF-8 file.
            engine.exportLog("pg-test")
            val expEv = awaitEvent<CoreEvent.LogExported>(queue) {
                it is CoreEvent.LogExported && it.sessionId == "pg-test"
            }
            assertTrue("exportPath must be non-empty", expEv.exportPath.isNotEmpty())
            val exportedFile = File(expEv.exportPath)
            assertTrue("Exported log file must exist", exportedFile.exists())
            val exportedText = exportedFile.readText(Charsets.UTF_8)
            assertTrue("Exported log must contain Vietnamese text", exportedText.contains("Tiếng Việt"))
            exportedFile.delete()
        } finally {
            engine.removeListener(listener)
            engine.shutdown()
        }
    }

    @Test
    fun androidKeystoreVaultAndEd25519KeygenRoundTrip() {
        val ctx = appContext()
        val vault = VaultStore(ctx)
        val engine = CoreEngine(ctx)
        val queue = LinkedBlockingQueue<CoreEvent>()
        val listener = object : CoreEngine.Listener {
            override fun onCoreEvent(event: CoreEvent) {
                queue.offer(event)
            }
        }
        engine.addListener(listener)
        try {
            assertTrue(engine.ensureStarted())
            awaitEvent<CoreEvent.HelloOk>(queue) { it is CoreEvent.HelloOk }

            engine.generateEd25519Key("kg-1", "ci@android")
            val kg = awaitEvent<CoreEvent.KeyGenerated>(queue) {
                it is CoreEvent.KeyGenerated && it.key.requestId == "kg-1"
            }
            assertTrue(kg.key.publicKey.startsWith("ssh-ed25519 "))
            assertTrue(kg.key.fingerprint.startsWith("SHA256:"))
            assertTrue(kg.key.privatePem.contains("BEGIN OPENSSH PRIVATE KEY"))

            val sealed = vault.encryptSecret(kg.key.privatePem)
            val unsealed = vault.decryptSecret(sealed)
            assertEquals(kg.key.privatePem, unsealed)
        } finally {
            engine.removeListener(listener)
            engine.shutdown()
        }
    }

    @Test
    fun liveSshTofuKnownHostsAndMultilingualSession() {
        val args = InstrumentationRegistry.getArguments()
        val portStr = args.getString("shellzero.ssh.port") ?: return // Skipped if no CI mock SSH server configured
        val port = portStr.toInt()
        val host = args.getString("shellzero.ssh.host") ?: "10.0.2.2"

        val ctx = appContext()
        val engine = CoreEngine(ctx)
        // Start with a clean known_hosts for deterministic TOFU verification.
        engine.knownHostsFile.delete()

        val queue = LinkedBlockingQueue<CoreEvent>()
        val listener = object : CoreEngine.Listener {
            override fun onCoreEvent(event: CoreEvent) {
                queue.offer(event)
            }
        }
        engine.addListener(listener)
        try {
            assertTrue(engine.ensureStarted())
            awaitEvent<CoreEvent.HelloOk>(queue) { it is CoreEvent.HelloOk }

            // 1. First connection must trigger TOFU unknown host-key prompt.
            engine.openSsh(
                sessionId = "ssh-ci",
                host = host,
                port = port,
                user = "shellzero",
                password = "ci-test-password",
                cols = 64,
                rows = 20,
            )
            val prompt = awaitEvent<CoreEvent.HostKeyRequired>(queue, 20L) {
                it is CoreEvent.HostKeyRequired && it.prompt.sessionId == "ssh-ci"
            }
            assertEquals("unknown", prompt.prompt.status)
            assertTrue(prompt.prompt.fingerprint.startsWith("SHA256:"))

            // 2. Trust & Save -> connects and receives multilingual SSH output.
            engine.openSsh(
                sessionId = "ssh-ci",
                host = host,
                port = port,
                user = "shellzero",
                password = "ci-test-password",
                trustHost = prompt.prompt.host,
                trustFingerprint = prompt.prompt.fingerprint,
                saveHostKey = true,
                cols = 64,
                rows = 20,
            )
            val opened = awaitEvent<CoreEvent.Opened>(queue, 20L) {
                it is CoreEvent.Opened && it.sessionId == "ssh-ci"
            }
            assertEquals("ssh", opened.kind)

            val frameEv = awaitEvent<CoreEvent.Frame>(queue, 15L) {
                it is CoreEvent.Frame &&
                    it.frame.sessionId == "ssh-ci" &&
                    frameText(it.frame).contains("SSH-OK")
            }
            val txt = frameText(frameEv.frame)
            assertTrue("Expected multilingual SSH banner:\n$txt", txt.contains("Tiếng Việt") && txt.contains("中文"))
            engine.closeSession("ssh-ci")

            // 3. Second connection must trust saved known_hosts pin with NO TOFU prompt.
            engine.openSsh(
                sessionId = "ssh-ci-2",
                host = host,
                port = port,
                user = "shellzero",
                password = "ci-test-password",
                cols = 64,
                rows = 20,
            )
            val opened2 = awaitEvent<CoreEvent.Opened>(queue, 20L) {
                it is CoreEvent.Opened && it.sessionId == "ssh-ci-2"
            }
            assertEquals("ssh", opened2.kind)
            engine.closeSession("ssh-ci-2")
        } finally {
            engine.removeListener(listener)
            engine.shutdown()
        }
    }

    @Test
    fun mainActivityLaunchesAndStaysAlive() {
        ActivityScenario.launch(MainActivity::class.java).use { scenario ->
            Thread.sleep(3000)
            scenario.onActivity { activity ->
                assertNotNull(activity.window)
                assertTrue(!activity.isFinishing)
                val focused = activity.currentFocus
                assertNotNull("TerminalView should hold initial focus on launch", focused)
                assertEquals("TerminalView", focused?.javaClass?.simpleName)
            }
        }
    }
}
