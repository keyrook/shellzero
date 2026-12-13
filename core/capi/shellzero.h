/*
 * ShellZero Core C ABI (shellzero.h)
 *
 * Minimal, handle-based C interface for iOS (Swift) and Android (Kotlin/JNI)
 * consumers driving ShellZero's Go Core + libghostty-vt engine.
 */
#ifndef SHELLZERO_H
#define SHELLZERO_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Returns a newly allocated UTF-8 version string ("shellzero/0.1.0 ghostty-vt/1.1.0").
 * Caller must free with shellzero_string_free(). */
char* shellzero_version(void);

/* Measures display width in terminal cells under DEC Mode 2027 grapheme clustering. */
int32_t shellzero_string_width(const char* utf8, size_t len);

/* Creates a standalone VT + IME session handle (> 0), or 0 on error. */
uint64_t shellzero_session_new(uint16_t cols, uint16_t rows);

/* Frees a session handle created by shellzero_session_new(). */
void shellzero_session_free(uint64_t handle);

/* Feeds raw UTF-8/VT bytes into the session's libghostty-vt terminal. Returns 0 on success. */
int32_t shellzero_session_feed(uint64_t handle, const uint8_t* data, size_t len);

/* Resizes the session grid. Returns 0 on success. */
int32_t shellzero_session_resize(uint64_t handle, uint16_t cols, uint16_t rows, uint32_t cell_w, uint32_t cell_h);

/* Sets IME input mode: 0 = Compose (Telex/VNI/CJK pre-edit), 1 = Raw. */
int32_t shellzero_session_set_input_mode(uint64_t handle, uint8_t mode);

/* Updates active IME pre-edit text; returns cell width of pre-edit overlay, or < 0 on error. */
int32_t shellzero_session_ime_set_composing(uint64_t handle, const char* utf8, size_t len, int32_t cursor_rune);

/* Commits IME text normalized to UTF-8 NFC. Returns newly allocated UTF-8 string
 * (caller frees with shellzero_string_free) containing the exact bytes to send to PTY. */
char* shellzero_session_ime_commit(uint64_t handle, const char* utf8, size_t len);

/* Extracts viewport plain text as a newly allocated UTF-8 string (free with shellzero_string_free). */
char* shellzero_session_plain_text(uint64_t handle, bool unwrap, bool trim);

/* Frees any char* returned by shellzero_* functions. */
void shellzero_string_free(char* s);

#ifdef __cplusplus
}
#endif

#endif /* SHELLZERO_H */
