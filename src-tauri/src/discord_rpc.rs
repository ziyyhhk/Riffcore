//! Discord Rich Presence over the local IPC pipe / Unix socket.
//!
//! Framing: `<i32 LE opcode><i32 LE payload len><utf8 JSON payload>`
//! Opcodes: Handshake 0, Frame 1, Close 2, Ping 3, Pong 4
//! Outbound handshake is opcode 0 (`{"v":1,"client_id":...}`); presence is
//! opcode 1 `SET_ACTIVITY`, sent only after the reader thread reports the
//! Discord `DISPATCH`/`READY` event for that connection.
//!
//! Threading (HANDOFF items 23/24): the connected stream is split with
//! `try_clone()` into a reader handle and a writer handle. The reader
//! thread owns READY detection, PING/PONG and EOF/error detection; it takes
//! the writer lock only for the duration of a single PONG `write_packet`.
//! The writer thread ticks every 250 ms, sends queued SET_ACTIVITY frames
//! on its own handle, and re-scans `pipe_candidates()` (per platform, in
//! the platform modules below) after EOF/error/Discord-restart with a 15 s
//! backoff. `set_activity` only enqueues onto a channel, so it never blocks
//! on a read. On Windows the reader peeks (`PeekNamedPipe`) instead of
//! blocking in `read_exact`, so a pending synchronous-pipe read never
//! stalls writes; on Unix it uses a 250 ms read timeout and an accumulator
//! that retains partial headers/payloads between reads.

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop {
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const CLIENT_ID: &str = "1520100510877749358";
/// Public logo asset, pinned to the release tag that ships it.
const LOGO_URL: &str =
    "https://raw.githubusercontent.com/ziyyhhk/riff-rust/v0.1.36/assets/riff-rust-logo.png";
/// Writer-thread tick: how often queued commands/EOF/READY are serviced.
const TICK: Duration = Duration::from_millis(250);
/// Delay between full candidate scans while Discord is unreachable and
/// before re-scanning after a lost connection. No busy spin.
const RECONNECT_BACKOFF: Duration = Duration::from_secs(15);
/// A connection that has not reported READY within this long is dropped
/// and re-scanned after the backoff.
const READY_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_PACKET: usize = 64 * 1024;

const OP_HANDSHAKE: i32 = 0;
const OP_FRAME: i32 = 1;
const OP_CLOSE: i32 = 2;
const OP_PING: i32 = 3;
const OP_PONG: i32 = 4;

/// One IPC transport stream. Platform modules implement this for their
/// named-pipe / Unix-socket stream; everything else (framing helpers,
/// activity payload, the writer loop) is shared and generic over it.
trait Transport: Sized + std::io::Read + Write + Send + 'static {
    fn candidates() -> Vec<PathBuf>;
    fn connect(path: &Path) -> std::io::Result<Self>;
    fn try_clone_stream(&self) -> std::io::Result<Self>;
    fn spawn_reader(
        reader: Self,
        writer: Arc<Mutex<Self>>,
        ready: Arc<AtomicBool>,
        eof: Arc<AtomicBool>,
        shutdown: Arc<AtomicBool>,
        error_pending: Arc<AtomicBool>,
        connected: Arc<AtomicBool>,
    ) -> std::io::Result<thread::JoinHandle<()>>;
}

#[cfg(windows)]
type PlatformTransport = windows_impl::WindowsTransport;
#[cfg(unix)]
type PlatformTransport = unix_impl::UnixTransport;
#[cfg(not(any(windows, unix)))]
type PlatformTransport = fallback_impl::FileTransport;

/// macOS/Linux candidate directories: $XDG_RUNTIME_DIR, then $TMPDIR,
/// then /tmp. Empty values are skipped and duplicates collapsed.
#[cfg(not(windows))]
fn unix_socket_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for var in ["XDG_RUNTIME_DIR", "TMPDIR"] {
        if let Ok(value) = std::env::var(var) {
            let dir = PathBuf::from(value);
            if !dir.as_os_str().is_empty() && !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
    }
    let tmp = PathBuf::from("/tmp");
    if !dirs.contains(&tmp) {
        dirs.push(tmp);
    }
    dirs
}

#[cfg(not(windows))]
fn unix_socket_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    for dir in unix_socket_dirs() {
        for id in 0..10 {
            candidates.push(dir.join(format!("discord-ipc-{id}")));
        }
    }
    candidates
}

fn lock_stream<T>(stream: &Mutex<T>) -> MutexGuard<'_, T> {
    // A poisoned lock only means a previous holder panicked mid-write; the
    // handle itself is still usable, and pipe errors must never panic here.
    stream.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn write_packet<W: Write>(file: &mut W, op: i32, payload: &str) -> std::io::Result<()> {
    if payload.len() > MAX_PACKET {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "discord rpc payload too large",
        ));
    }
    let mut buf = Vec::with_capacity(8 + payload.len());
    buf.extend_from_slice(&op.to_le_bytes());
    buf.extend_from_slice(&(payload.len() as i32).to_le_bytes());
    buf.extend_from_slice(payload.as_bytes());
    file.write_all(&buf)
}

/// Pull one complete packet out of the reader accumulator, retaining any
/// partial header/payload bytes for the next read. The declared length is
/// validated (`MAX_PACKET`) as soon as the 8-byte header is present; an
/// oversized/negative length is a hard error so a desynced stream is
/// dropped and re-scanned instead of waited on forever.
fn extract_packet(buffer: &mut Vec<u8>) -> std::io::Result<Option<(i32, Vec<u8>)>> {
    if buffer.len() < 8 {
        return Ok(None);
    }
    let mut op_bytes = [0u8; 4];
    let mut len_bytes = [0u8; 4];
    match (buffer.get(0..4), buffer.get(4..8)) {
        (Some(op), Some(len)) => {
            op_bytes.copy_from_slice(op);
            len_bytes.copy_from_slice(len);
        }
        _ => return Ok(None),
    }
    let op = i32::from_le_bytes(op_bytes);
    let len_i32 = i32::from_le_bytes(len_bytes);
    if len_i32 < 0 || len_i32 as usize > MAX_PACKET {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "discord rpc packet too large",
        ));
    }
    let len = len_i32 as usize;
    if buffer.len() < 8 + len {
        return Ok(None);
    }
    let payload: Vec<u8> = buffer.drain(8..8 + len).collect();
    buffer.drain(..8);
    Ok(Some((op, payload)))
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn has_ws_or_control(s: &str) -> bool {
    s.chars().any(|c| c.is_whitespace() || c.is_control())
}

/// Track art must be a sane public https URL: length-capped, no whitespace
/// or control characters, and never a loopback/dev URL Discord would reject.
fn valid_thumb(thumb: &str) -> bool {
    thumb.starts_with("https://")
        && thumb.len() <= 1024
        && !has_ws_or_control(thumb)
        && !thumb.contains("127.0.0.1")
        && !thumb.to_ascii_lowercase().contains("localhost")
}

#[derive(Debug)]
pub enum Cmd {
    Set(Value),
    Clear,
    Reconnect,
}

struct Shared {
    enabled: bool,
}

/// Handle for Discord Rich Presence. Clone-friendly; the background thread
/// lives for the life of the process.
#[allow(dead_code)]
pub struct DiscordRpc {
    shared: Arc<Mutex<Shared>>,
    connected: Arc<AtomicBool>,
    tx: Mutex<mpsc::Sender<Cmd>>,
    threads: Mutex<Vec<thread::JoinHandle<()>>>,
}

impl DiscordRpc {
    pub fn new() -> Self {
        let shared = Arc::new(Mutex::new(Shared { enabled: false }));
        let connected = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();

        let worker = {
            let shared = Arc::clone(&shared);
            let connected = Arc::clone(&connected);
            thread::Builder::new()
                .name("discord-rpc".into())
                .spawn(move || rpc_loop::<PlatformTransport>(shared, connected, rx))
        };
        let threads = match worker {
            Ok(handle) => vec![handle],
            Err(e) => {
                crate::util::log_line("WARN", &format!("discord rpc: worker spawn failed: {e}"));
                Vec::new()
            }
        };

        Self {
            shared,
            connected,
            tx: Mutex::new(tx),
            threads: Mutex::new(threads),
        }
    }

    pub fn set_enabled(&self, enabled: bool) -> bool {
        if let Ok(mut guard) = self.shared.lock() {
            guard.enabled = enabled;
            let cmd = if enabled { Cmd::Reconnect } else { Cmd::Clear };
            let _ = self.tx.lock().map(|tx| tx.send(cmd));
        }
        if !enabled {
            self.connected.store(false, Ordering::Relaxed);
        }
        enabled
    }

    pub fn is_enabled(&self) -> bool {
        self.shared.lock().map(|s| s.enabled).unwrap_or(false)
    }

    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::Relaxed)
    }

    pub fn set_activity(&self, track_info: Value) {
        if !self.is_enabled() {
            return;
        }
        // Channel send only: never reads/waits on the pipe, so callers
        // (including the UI thread) can never block on Discord I/O. The
        // writer loop dedups identical activities and logs once per real
        // write, so nothing is logged per received update here.
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Cmd::Set(track_info));
        }
    }

    pub fn clear_activity(&self) {
        if !self.is_enabled() {
            return;
        }
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Cmd::Clear);
        }
    }

    pub fn reconnect(&self) {
        if !self.is_enabled() {
            return;
        }
        if let Ok(tx) = self.tx.lock() {
            let _ = tx.send(Cmd::Reconnect);
        }
    }
}

/// One live connection: the split writer handle plus the flags the reader
/// thread owns (READY / EOF / ERROR), when the handshake completed, and
/// the reader thread itself.
struct Connection<T: Transport> {
    writer: Arc<Mutex<T>>,
    ready: Arc<AtomicBool>,
    eof: Arc<AtomicBool>,
    shutdown: Arc<AtomicBool>,
    error_pending: Arc<AtomicBool>,
    pipe_since: Instant,
    reader: Option<thread::JoinHandle<()>>,
}

/// Close a connection we own: signal the reader to stop and join it (it
/// polls every <=250 ms, so this cannot hang), then drop both handles.
fn close_connection<T: Transport>(conn: Option<Connection<T>>, connected: &AtomicBool) -> Option<Connection<T>> {
    if let Some(mut conn) = conn {
        conn.shutdown.store(true, Ordering::Relaxed);
        conn.ready.store(false, Ordering::Relaxed);
        connected.store(false, Ordering::Relaxed);
        if let Some(reader) = conn.reader.take() {
            let _ = reader.join();
        }
    }
    None
}

fn try_connect<T: Transport>(connected: Arc<AtomicBool>) -> Option<Connection<T>> {
    for path in T::candidates() {
        let stream = match T::connect(&path) {
            Ok(stream) => stream,
            Err(_) => continue,
        };
        // Split into independent read/write handles. The reader blocks (or
        // peeks, on Windows) on its handle while the writer locks the write
        // handle only for the duration of each write_packet.
        let reader_stream = match stream.try_clone_stream() {
            Ok(reader) => reader,
            Err(e) => {
                crate::util::log_line("WARN", &format!("discord rpc: pipe split failed for {path:?}: {e}"));
                continue;
            }
        };
        let writer = Arc::new(Mutex::new(stream));
        // Handshake first (opcode 0). No read here: waiting for READY is
        // the reader thread's job, so a silent peer cannot stall connects
        // beyond this single small write.
        let handshake = json!({ "v": 1, "client_id": CLIENT_ID }).to_string();
        let handshake_ok = {
            let mut file = lock_stream(&writer);
            write_packet(&mut *file, OP_HANDSHAKE, &handshake).is_ok()
        };
        if !handshake_ok {
            continue;
        }
        let ready = Arc::new(AtomicBool::new(false));
        let eof = Arc::new(AtomicBool::new(false));
        let shutdown = Arc::new(AtomicBool::new(false));
        let error_pending = Arc::new(AtomicBool::new(false));
        let reader = T::spawn_reader(
            reader_stream,
            Arc::clone(&writer),
            Arc::clone(&ready),
            Arc::clone(&eof),
            Arc::clone(&shutdown),
            Arc::clone(&error_pending),
            Arc::clone(&connected),
        );
        match reader {
            Ok(reader) => {
                return Some(Connection {
                    writer,
                    ready,
                    eof,
                    shutdown,
                    error_pending,
                    pipe_since: Instant::now(),
                    reader: Some(reader),
                });
            }
            Err(e) => {
                crate::util::log_line("WARN", &format!("discord rpc: reader spawn failed: {e}"));
                continue;
            }
        }
    }
    None
}

/// Handle one inbound packet on the reader thread. Returns false when the
/// connection must be dropped (OP_CLOSE or a failed PONG write). READY
/// ownership lives here: `ready`/`connected` flip only on DISPATCH/READY,
/// and ERROR flips `connected` off and flags the writer for its one-shot
/// thumbnail-less fallback resend.
fn handle_reader_packet<W: Write + Send>(
    op: i32,
    payload: &[u8],
    writer: &Arc<Mutex<W>>,
    ready: &AtomicBool,
    connected: &AtomicBool,
    error_pending: &AtomicBool,
) -> bool {
    match op {
        OP_PING => {
            let text = String::from_utf8_lossy(payload);
            let mut file = lock_stream(writer);
            write_packet(&mut *file, OP_PONG, &text).is_ok()
        }
        OP_FRAME => {
            let frame: Value = serde_json::from_slice(payload).unwrap_or(Value::Null);
            match frame.get("cmd").and_then(Value::as_str) {
                Some("DISPATCH") if frame.get("evt").and_then(Value::as_str) == Some("READY") => {
                    ready.store(true, Ordering::Relaxed);
                    if !connected.swap(true, Ordering::Relaxed) {
                        crate::util::log_line("INFO", "discord rpc connected");
                    }
                    true
                }
                Some("SET_ACTIVITY") | Some("ERROR") => {
                    let error = frame.get("evt").and_then(Value::as_str) == Some("ERROR") || frame.get("cmd").and_then(Value::as_str) == Some("ERROR");
                    if error {
                        // A rejected activity must be visible in the log, not silent:
                        // otherwise the app looks connected while Discord shows nothing.
                        connected.store(false, Ordering::Relaxed);
                        error_pending.store(true, Ordering::Relaxed);
                        let text: String = frame.to_string().chars().take(512).collect();
                        crate::util::log_line("WARN", &format!("discord rpc rejected activity: {text}"));
                    } else if let Some(code) = frame.get("data").and_then(|d| d.get("code")).and_then(Value::as_i64) {
                        if code != 0 {
                            let message = frame
                                .get("data")
                                .and_then(|d| d.get("message"))
                                .and_then(Value::as_str)
                                .unwrap_or("?");
                            connected.store(false, Ordering::Relaxed);
                            error_pending.store(true, Ordering::Relaxed);
                            crate::util::log_line("WARN", &format!("discord rpc error {code}: {message}"));
                        }
                    }
                    true
                }
                _ => true,
            }
        }
        OP_CLOSE => {
            crate::util::log_line("WARN", "discord rpc: pipe closed by Discord");
            false
        }
        _ => true,
    }
}

/// Stamp `startTimestamp` once, when the track activity is first queued, so
/// re-sends after READY/reconnect keep the same start. A caller-supplied
/// start is kept only when sane (0 < start <= now + 300s clock-skew slack);
/// anything else is replaced with now.
fn stamp_activity_start(activity: &mut Value) {
    if activity.get("mode").and_then(Value::as_str).is_some_and(|m| m == "browsing") {
        return;
    }
    let now = now_secs();
    let valid = activity
        .get("startTimestamp")
        .and_then(Value::as_i64)
        .map(|ts| ts > 0 && ts <= now + 300)
        .unwrap_or(false);
    if valid {
        return;
    }
    if now > 0 {
        if let Some(obj) = activity.as_object_mut() {
            obj.insert("startTimestamp".to_string(), json!(now));
        }
    }
}

/// The last track activity with every caller art field removed, so the
/// ERROR fallback resends the same presence with the logo asset instead.
fn without_thumbnail(value: &Value) -> Value {
    let mut stripped = value.clone();
    if let Some(obj) = stripped.as_object_mut() {
        obj.remove("thumbnail");
        obj.remove("cover");
        obj.remove("large_image");
    }
    stripped
}

fn rpc_loop<T: Transport>(shared: Arc<Mutex<Shared>>, connected: Arc<AtomicBool>, rx: mpsc::Receiver<Cmd>) {
    let mut conn: Option<Connection<T>> = None;
    let mut last_activity: Option<Value> = None;
    // Last track activity actually written successfully on a connection…
    let mut last_sent: Option<Value> = None;
    // …and whether a SET_ACTIVITY (or clear) is still owed to Discord.
    // Cleared only by a successful write after READY (or a dedup skip).
    let mut needs_send = false;
    // One-shot ERROR fallback guard; reset on Cmd::Set and on READY.
    let mut error_fallback_used = false;
    let mut was_ready = false;
    // None = a scan is due immediately. No Instant arithmetic on the
    // "already due" path, so there is no subtraction-underflow panic.
    let mut reconnect_at: Option<Instant> = None;
    let mut warned_missing = false;

    loop {
        match rx.recv_timeout(TICK) {
            Ok(Cmd::Set(mut activity)) => {
                stamp_activity_start(&mut activity);
                last_activity = Some(activity);
                needs_send = true;
                error_fallback_used = false;
                // NOTE: a new track must not pull the reconnect scan
                // forward — reconnect_at is deliberately untouched here.
            }
            Ok(Cmd::Clear) => {
                last_activity = None;
                needs_send = true;
            }
            Ok(Cmd::Reconnect) => {
                conn = close_connection(conn, &connected);
                last_sent = None;
                was_ready = false;
                error_fallback_used = false;
                needs_send = needs_send || last_activity.is_some();
                reconnect_at = None;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                let _ = close_connection(conn, &connected);
                return;
            }
        }

        let enabled = shared.lock().map(|s| s.enabled).unwrap_or(false);
        if !enabled {
            if conn.is_some() {
                let ready = conn.as_ref().map(|c| c.ready.load(Ordering::Relaxed)).unwrap_or(false);
                if ready {
                    if let Some(c) = conn.as_ref() {
                        let mut file = lock_stream(&c.writer);
                        let _ = send_clear(&mut *file);
                    }
                }
                conn = close_connection(conn, &connected);
                last_sent = None;
                was_ready = false;
            }
            last_activity = None;
            needs_send = false;
            connected.store(false, Ordering::Relaxed);
            continue;
        }

        // READY timeout: a pipe that handshook but never became ready is
        // dropped and re-scanned after the backoff, not waited on forever.
        let ready_timed_out = conn
            .as_ref()
            .map(|c| !c.ready.load(Ordering::Relaxed) && c.pipe_since.elapsed() > READY_TIMEOUT)
            .unwrap_or(false);
        if ready_timed_out {
            crate::util::log_line("WARN", "discord rpc: no READY from Discord within 5s; reconnecting");
            conn = close_connection(conn, &connected);
            last_sent = None;
            was_ready = false;
            needs_send = needs_send || last_activity.is_some();
            reconnect_at = Some(Instant::now() + RECONNECT_BACKOFF);
        }

        // Reader owns EOF: if it exited, drop both handles and schedule a
        // fresh candidate scan after the backoff (covers Discord restart /
        // pipe replacement). Explicit Reconnect above bypasses the wait.
        let reader_eof = conn.as_ref().map(|c| c.eof.load(Ordering::Relaxed)).unwrap_or(false);
        if reader_eof {
            conn = close_connection(conn, &connected);
            last_sent = None;
            was_ready = false;
            needs_send = needs_send || last_activity.is_some();
            reconnect_at = Some(Instant::now() + RECONNECT_BACKOFF);
            warned_missing = false;
        }

        // READY edge for this connection: whatever was sent on a previous
        // pipe (or before READY) must be re-asserted, dedup starts clean,
        // and the ERROR fallback is re-armed.
        let ready_now = conn.as_ref().map(|c| c.ready.load(Ordering::Relaxed)).unwrap_or(false);
        if ready_now && !was_ready {
            last_sent = None;
            error_fallback_used = false;
            needs_send = needs_send || last_activity.is_some();
        }
        was_ready = ready_now;

        // ERROR fallback (one-shot): Discord rejected the activity (most
        // often the art URL). Resend the last track once without any
        // caller thumbnail; on a successful write we are connected again.
        let error_now = conn.as_ref().map(|c| c.error_pending.load(Ordering::Relaxed)).unwrap_or(false);
        if error_now {
            if let Some(c) = conn.as_ref() {
                c.error_pending.store(false, Ordering::Relaxed);
            }
            let is_track = last_activity
                .as_ref()
                .map(|a| !a.get("mode").and_then(Value::as_str).is_some_and(|m| m == "browsing"))
                .unwrap_or(false);
            if !error_fallback_used && is_track {
                error_fallback_used = true;
                if let Some(act) = last_activity.clone() {
                    let stripped = without_thumbnail(&act);
                    let writer = conn.as_ref().map(|c| Arc::clone(&c.writer));
                    if let Some(writer) = writer {
                        if send_presence(&writer, &stripped, &connected) {
                            connected.store(true, Ordering::Relaxed);
                            last_sent = Some(act);
                            needs_send = false;
                        } else {
                            conn = close_connection(conn, &connected);
                            last_sent = None;
                            was_ready = false;
                            reconnect_at = Some(Instant::now() + RECONNECT_BACKOFF);
                        }
                    }
                }
            }
        }

        // SET_ACTIVITY (opcode 1) only after READY for this connection. A
        // failed write here — including the first send right after READY —
        // drops the pipe so the reader/writer pair is rebuilt from a fresh
        // scan instead of limping on a half-dead handle.
        if needs_send && ready_now {
            let duplicate = match (&last_sent, &last_activity) {
                (Some(sent), Some(act)) => conn.is_some() && sent == act,
                _ => false,
            };
            if duplicate {
                needs_send = false;
            } else if let Some(writer) = conn.as_ref().map(|c| Arc::clone(&c.writer)) {
                let sent = match last_activity.as_ref() {
                    Some(activity) => send_presence(&writer, activity, &connected),
                    None => {
                        let mut file = lock_stream(&writer);
                        match send_clear(&mut *file) {
                            Ok(()) => {
                                connected.store(true, Ordering::Relaxed);
                                true
                            }
                            Err(e) => {
                                connected.store(false, Ordering::Relaxed);
                                crate::util::log_line("WARN", &format!("discord rpc clear write failed: {e}"));
                                false
                            }
                        }
                    }
                };
                if sent {
                    needs_send = false;
                    last_sent = match &last_activity {
                        Some(act) => Some(act.clone()),
                        None => None,
                    };
                } else {
                    conn = close_connection(conn, &connected);
                    last_sent = None;
                    was_ready = false;
                    reconnect_at = Some(Instant::now() + RECONNECT_BACKOFF);
                }
            }
        }

        let scan_due = reconnect_at.map_or(true, |at| Instant::now() >= at);
        if conn.is_none() && scan_due {
            // Anchor the backoff at the attempt: success-then-EOF and
            // failure paths both re-anchor explicitly above, and a scan
            // that finds no Discord can never spin tighter than 15 s.
            reconnect_at = Some(Instant::now() + RECONNECT_BACKOFF);
            match try_connect::<T>(Arc::clone(&connected)) {
                Some(new_conn) => {
                    conn = Some(new_conn);
                    was_ready = false;
                    needs_send = needs_send || last_activity.is_some();
                    warned_missing = false;
                }
                None => {
                    if !warned_missing {
                        crate::util::log_line("WARN", "discord rpc: Discord not running; retrying");
                        warned_missing = true;
                    }
                }
            }
        }
    }
}

fn activity_from(value: &Value) -> Value {
    // Non-playing presence: "Riff Rust — Browsing X" / "Searching songs" etc.
    // The renderer sends this instead of a track activity when nothing plays.
    if value.get("mode").and_then(Value::as_str) == Some("browsing") {
        let details = value.get("details").and_then(Value::as_str).unwrap_or("Riff Rust").chars().take(128).collect::<String>();
        let mut activity = json!({ "type": 0, "name": "Riff Rust", "details": details, "instance": false });
        if let Some(state) = value.get("state").and_then(Value::as_str) {
            if !state.is_empty() {
                activity["state"] = json!(state.chars().take(128).collect::<String>());
            }
        }
        let thumb = value
            .get("thumbnail")
            .and_then(Value::as_str)
            .filter(|thumb| valid_thumb(thumb));
        activity["assets"] = json!({
            "large_image": thumb.unwrap_or(LOGO_URL),
            "large_text": "Riff Rust",
        });
        if let Some(url) = value.get("url").and_then(Value::as_str) {
            if url.starts_with("https://") && url.len() <= 512 && !has_ws_or_control(url) {
                activity["buttons"] = json!([{ "label": "Open Riff Rust", "url": url }]);
            }
        }
        return activity;
    }

    let title = match value.get("title").and_then(Value::as_str) {
        Some(t) if t.trim().is_empty() => "Unknown track ".to_string(),
        Some(t) if t.chars().count() >= 2 => t.chars().take(128).collect::<String>(),
        Some(t) => format!("{t} ").chars().take(2).collect(),
        None => "Unknown track ".to_string(),
    };
    let artist = match value.get("artist").and_then(Value::as_str) {
        Some(a) if a.trim().is_empty() => "Unknown artist".to_string(),
        Some(a) if a.chars().count() >= 2 => a.chars().take(128).collect::<String>(),
        Some(a) => format!("{a} ").chars().take(2).collect(),
        None => "Unknown artist".to_string(),
    };
    let paused = value.get("paused").and_then(Value::as_bool) == Some(true);
    let state = if value.get("artistInStatus").and_then(Value::as_bool) == Some(false) {
        let platform = value
            .get("platform")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .unwrap_or("Riff Rust");
        format!("Listening on {platform}").chars().take(128).collect::<String>()
    } else {
        artist
    };
    let state = if paused {
        format!("Paused — {state}").chars().take(128).collect::<String>()
    } else {
        state
    };
    let duration_secs = value.get("duration").and_then(Value::as_f64).unwrap_or(0.0).max(0.0);
    let now = now_secs();
    let raw_start = value.get("startTimestamp").and_then(Value::as_i64);
    let start = match raw_start {
        Some(s) if s > 0 && s <= now + 300 => s,
        _ => now,
    };
    let mut activity = json!({
        "type": 2,
        "name": "Riff Rust",
        "details": title,
        "state": state,
        "instance": false,
        "timestamps": { "start": start },
    });
    if !paused && duration_secs > 0.0 {
        let end = start + duration_secs.floor() as i64;
        if end > start {
            activity["timestamps"]["end"] = json!(end);
        }
    }
    if let Some(url) = value.get("url").and_then(Value::as_str) {
        if url.starts_with("https://") && url.len() <= 512 && !has_ws_or_control(url) {
            activity["buttons"] = json!([{ "label": "Listen", "url": url }]);
        }
    }
    // Caller-provided track art, in order: thumbnail, then cover, then an
    // explicit large_image id/URL. Anything else falls back to the logo;
    // no asset fields are invented beyond the existing set.
    let thumb = ["thumbnail", "cover", "large_image"]
        .iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .filter(|thumb| valid_thumb(thumb));
    activity["assets"] = match thumb {
        Some(thumb) => json!({
            "large_image": thumb,
            "large_text": title,
            "small_image": LOGO_URL,
            "small_text": "Riff Rust",
        }),
        None => json!({
            "large_image": LOGO_URL,
            "large_text": "Riff Rust",
            "small_image": LOGO_URL,
            "small_text": "Riff Rust",
        }),
    };
    activity
}

fn call_set_activity<W: Write>(file: &mut W, activity: &Value) -> std::io::Result<()> {
    let nonce = format!("{:016x}", rand::random::<u64>());
    let frame = json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": std::process::id(), "activity": activity },
        "evt": null,
        "nonce": nonce
    })
    .to_string();
    write_packet(file, OP_FRAME, &frame)
}

fn send_clear<W: Write>(file: &mut W) -> std::io::Result<()> {
    let nonce = format!("{:016x}", rand::random::<u64>());
    let frame = json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": std::process::id() },
        "evt": null,
        "nonce": nonce
    })
    .to_string();
    write_packet(file, OP_FRAME, &frame)
}

fn send_presence<W: Write + Send>(writer: &Arc<Mutex<W>>, activity: &Value, connected: &AtomicBool) -> bool {
    let presence = activity_from(activity);
    let result = {
        // Writer lock held only for this one framed write.
        let mut file = lock_stream(writer);
        call_set_activity(&mut *file, &presence)
    };
    match result {
        Ok(()) => {
            let label = if activity.get("mode").and_then(Value::as_str) == Some("browsing") {
                activity.get("state").and_then(Value::as_str).unwrap_or("Browsing").to_string()
            } else {
                let title = activity.get("title").and_then(Value::as_str).unwrap_or("?");
                let artist = activity.get("artist").and_then(Value::as_str).unwrap_or("?");
                format!("{artist} — {title}")
            };
            crate::util::log_line("INFO", &format!("discord activity sent: {label}"));
            // A successful write on a READY session restores connected
            // after an ERROR cleared it (the fallback path also sets it).
            connected.store(true, Ordering::Relaxed);
            true
        }
        Err(e) => {
            connected.store(false, Ordering::Relaxed);
            crate::util::log_line("WARN", &format!("discord activity write failed: {e}"));
            false
        }
    }
}

#[cfg(windows)]
mod windows_impl {
    use super::*;
    use std::ffi::c_void;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::windows::io::AsRawHandle;

    #[link(name = "kernel32")]
    extern "system" {
        fn PeekNamedPipe(
            pipe: *mut c_void,
            buffer: *mut c_void,
            buffer_size: u32,
            bytes_read: *mut u32,
            bytes_available: *mut u32,
            bytes_left: *mut u32,
        ) -> i32;
    }

    pub struct WindowsTransport(File);

    impl std::io::Read for WindowsTransport {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for WindowsTransport {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.0.flush()
        }
    }

    impl Transport for WindowsTransport {
        fn candidates() -> Vec<PathBuf> {
            // Windows: \\.\pipe\discord-ipc-0 ..= \\.\pipe\discord-ipc-9.
            (0..10)
                .map(|id| PathBuf::from(format!(r"\\.\pipe\discord-ipc-{id}")))
                .collect()
        }

        fn connect(path: &Path) -> std::io::Result<Self> {
            File::options().read(true).write(true).open(path).map(Self)
        }

        fn try_clone_stream(&self) -> std::io::Result<Self> {
            self.0.try_clone().map(Self)
        }

        fn spawn_reader(
            reader: Self,
            writer: Arc<Mutex<Self>>,
            ready: Arc<AtomicBool>,
            eof: Arc<AtomicBool>,
            shutdown: Arc<AtomicBool>,
            error_pending: Arc<AtomicBool>,
            connected: Arc<AtomicBool>,
        ) -> std::io::Result<thread::JoinHandle<()>> {
            thread::Builder::new()
                .name("discord-rpc-reader".into())
                .spawn(move || reader_loop(reader, writer, ready, eof, shutdown, error_pending, connected))
        }
    }

    fn peek_available(file: &File) -> std::io::Result<u32> {
        let handle = file.as_raw_handle() as *mut c_void;
        let mut available = 0u32;
        let ok = unsafe {
            PeekNamedPipe(
                handle,
                std::ptr::null_mut(),
                0,
                std::ptr::null_mut(),
                &mut available,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            Err(std::io::Error::last_os_error())
        } else {
            Ok(available)
        }
    }

    /// Windows reader: peeks so a pending synchronous-pipe read never
    /// stalls the writer handle, accumulates bytes, and retains partial
    /// packets between reads. Owns READY/EOF for the connection.
    fn reader_loop(
        mut reader: WindowsTransport,
        writer: Arc<Mutex<WindowsTransport>>,
        ready: Arc<AtomicBool>,
        eof: Arc<AtomicBool>,
        shutdown: Arc<AtomicBool>,
        error_pending: Arc<AtomicBool>,
        connected: Arc<AtomicBool>,
    ) {
        let mut buffer: Vec<u8> = Vec::with_capacity(16 * 1024);
        let mut chunk = [0u8; 8192];
        let mut close_reason: Option<String> = None;

        'outer: loop {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }
            match peek_available(&reader.0) {
                Ok(0) => {
                    thread::sleep(Duration::from_millis(50));
                    continue;
                }
                Ok(available) => {
                    let want = usize::try_from(available)
                        .unwrap_or(chunk.len())
                        .min(chunk.len());
                    match reader.read(&mut chunk[..want]) {
                        Ok(0) => {
                            close_reason = Some("pipe EOF".to_string());
                            break;
                        }
                        Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(e) => {
                            close_reason = Some(format!("read failed: {e}"));
                            break;
                        }
                    }
                }
                Err(e) => {
                    close_reason = Some(format!("pipe lost: {e}"));
                    break;
                }
            }

            loop {
                match extract_packet(&mut buffer) {
                    Ok(Some((op, payload))) => {
                        if !handle_reader_packet(op, &payload, &writer, &ready, &connected, &error_pending) {
                            if op == OP_PING && close_reason.is_none() {
                                close_reason = Some("pong write failed".to_string());
                            }
                            break 'outer;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        close_reason = Some(format!("invalid packet: {e}"));
                        break 'outer;
                    }
                }
            }
        }

        ready.store(false, Ordering::Relaxed);
        connected.store(false, Ordering::Relaxed);
        eof.store(true, Ordering::Relaxed);
        if !shutdown.load(Ordering::Relaxed) {
            if let Some(reason) = close_reason {
                crate::util::log_line("WARN", &format!("discord rpc: connection lost ({reason})"));
            }
        }
    }
}

#[cfg(unix)]
mod unix_impl {
    use super::*;
    use std::io::{Read, Write};
    use std::os::unix::net::UnixStream;

    pub struct UnixTransport(UnixStream);

    impl Read for UnixTransport {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for UnixTransport {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.0.flush()
        }
    }

    impl Transport for UnixTransport {
        fn candidates() -> Vec<PathBuf> {
            // $XDG_RUNTIME_DIR, then $TMPDIR, then /tmp (deduped,
            // non-empty only), each with discord-ipc-0..=9 in order.
            unix_socket_candidates()
        }

        fn connect(path: &Path) -> std::io::Result<Self> {
            UnixStream::connect(path).map(Self)
        }

        fn try_clone_stream(&self) -> std::io::Result<Self> {
            self.0.try_clone().map(Self)
        }

        fn spawn_reader(
            reader: Self,
            writer: Arc<Mutex<Self>>,
            ready: Arc<AtomicBool>,
            eof: Arc<AtomicBool>,
            shutdown: Arc<AtomicBool>,
            error_pending: Arc<AtomicBool>,
            connected: Arc<AtomicBool>,
        ) -> std::io::Result<thread::JoinHandle<()>> {
            // 250 ms read timeout: reads return WouldBlock when idle so
            // the loop can notice shutdown, while the accumulator below
            // retains any partial header/payload across timeouts.
            reader.0.set_read_timeout(Some(TICK))?;
            thread::Builder::new()
                .name("discord-rpc-reader".into())
                .spawn(move || reader_loop(reader, writer, ready, eof, shutdown, error_pending, connected))
        }
    }

    /// Unix reader: timeout reads into the shared accumulator parser,
    /// retaining partial packets. Owns READY/EOF for the connection.
    fn reader_loop(
        mut reader: UnixTransport,
        writer: Arc<Mutex<UnixTransport>>,
        ready: Arc<AtomicBool>,
        eof: Arc<AtomicBool>,
        shutdown: Arc<AtomicBool>,
        error_pending: Arc<AtomicBool>,
        connected: Arc<AtomicBool>,
    ) {
        let mut buffer: Vec<u8> = Vec::with_capacity(16 * 1024);
        let mut chunk = [0u8; 8192];
        let mut close_reason: Option<String> = None;

        'outer: loop {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }
            match reader.read(&mut chunk) {
                Ok(0) => {
                    close_reason = Some("pipe EOF".to_string());
                    break;
                }
                Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                Err(e)
                    if e.kind() == std::io::ErrorKind::WouldBlock
                        || e.kind() == std::io::ErrorKind::TimedOut =>
                {
                    continue;
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    close_reason = Some(format!("read failed: {e}"));
                    break;
                }
            }

            loop {
                match extract_packet(&mut buffer) {
                    Ok(Some((op, payload))) => {
                        if !handle_reader_packet(op, &payload, &writer, &ready, &connected, &error_pending) {
                            if op == OP_PING && close_reason.is_none() {
                                close_reason = Some("pong write failed".to_string());
                            }
                            break 'outer;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        close_reason = Some(format!("invalid packet: {e}"));
                        break 'outer;
                    }
                }
            }
        }

        ready.store(false, Ordering::Relaxed);
        connected.store(false, Ordering::Relaxed);
        eof.store(true, Ordering::Relaxed);
        if !shutdown.load(Ordering::Relaxed) {
            if let Some(reason) = close_reason {
                crate::util::log_line("WARN", &format!("discord rpc: connection lost ({reason})"));
            }
        }
    }
}

#[cfg(not(any(windows, unix)))]
mod fallback_impl {
    use super::*;
    use std::fs::File;
    use std::io::{Read, Write};

    pub struct FileTransport(File);

    impl Read for FileTransport {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(buf)
        }
    }

    impl Write for FileTransport {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.write(buf)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            self.0.flush()
        }
    }

    impl Transport for FileTransport {
        fn candidates() -> Vec<PathBuf> {
            unix_socket_candidates()
        }

        fn connect(path: &Path) -> std::io::Result<Self> {
            File::options().read(true).write(true).open(path).map(Self)
        }

        fn try_clone_stream(&self) -> std::io::Result<Self> {
            self.0.try_clone().map(Self)
        }

        fn spawn_reader(
            reader: Self,
            writer: Arc<Mutex<Self>>,
            ready: Arc<AtomicBool>,
            eof: Arc<AtomicBool>,
            shutdown: Arc<AtomicBool>,
            error_pending: Arc<AtomicBool>,
            connected: Arc<AtomicBool>,
        ) -> std::io::Result<thread::JoinHandle<()>> {
            thread::Builder::new()
                .name("discord-rpc-reader".into())
                .spawn(move || reader_loop(reader, writer, ready, eof, shutdown, error_pending, connected))
        }
    }

    fn reader_loop(
        mut reader: FileTransport,
        writer: Arc<Mutex<FileTransport>>,
        ready: Arc<AtomicBool>,
        eof: Arc<AtomicBool>,
        shutdown: Arc<AtomicBool>,
        error_pending: Arc<AtomicBool>,
        connected: Arc<AtomicBool>,
    ) {
        let mut buffer: Vec<u8> = Vec::with_capacity(16 * 1024);
        let mut chunk = [0u8; 8192];
        let mut close_reason: Option<String> = None;

        'outer: loop {
            if shutdown.load(Ordering::Relaxed) {
                break;
            }
            match reader.read(&mut chunk) {
                Ok(0) => {
                    close_reason = Some("pipe EOF".to_string());
                    break;
                }
                Ok(n) => buffer.extend_from_slice(&chunk[..n]),
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    close_reason = Some(format!("read failed: {e}"));
                    break;
                }
            }

            loop {
                match extract_packet(&mut buffer) {
                    Ok(Some((op, payload))) => {
                        if !handle_reader_packet(op, &payload, &writer, &ready, &connected, &error_pending) {
                            if op == OP_PING && close_reason.is_none() {
                                close_reason = Some("pong write failed".to_string());
                            }
                            break 'outer;
                        }
                    }
                    Ok(None) => break,
                    Err(e) => {
                        close_reason = Some(format!("invalid packet: {e}"));
                        break 'outer;
                    }
                }
            }
        }

        ready.store(false, Ordering::Relaxed);
        connected.store(false, Ordering::Relaxed);
        eof.store(true, Ordering::Relaxed);
        if !shutdown.load(Ordering::Relaxed) {
            if let Some(reason) = close_reason {
                crate::util::log_line("WARN", &format!("discord rpc: connection lost ({reason})"));
            }
        }
    }
}
}

#[cfg(any(target_os = "android", target_os = "ios"))]
mod mobile {
    pub struct DiscordRpc;
    impl DiscordRpc {
        pub fn new() -> Self { Self }
        pub fn set_enabled(&self, _: bool) -> bool { false }
        pub fn is_enabled(&self) -> bool { false }
        pub fn is_connected(&self) -> bool { false }
        pub fn set_activity(&self, _: serde_json::Value) {}
        pub fn clear_activity(&self) {}
        pub fn reconnect(&self) {}
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use desktop::DiscordRpc;
#[cfg(any(target_os = "android", target_os = "ios"))]
pub use mobile::DiscordRpc;
