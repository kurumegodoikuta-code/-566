package com.s5spp.tester.bluetooth

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.s5spp.tester.protocol.ParsedPacket
import com.s5spp.tester.protocol.S5Ack
import com.s5spp.tester.protocol.S5Protocol
import com.s5spp.tester.protocol.S5StatusSnapshot
import com.s5spp.tester.protocol.S5StatusTracker
import com.s5spp.tester.protocol.S5StreamParser
import com.s5spp.tester.protocol.isEightBytePeriodicFrame
import com.s5spp.tester.protocol.parseS5Ack
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

data class PairedDeviceItem(
    val name: String,
    val address: String,
    val device: BluetoothDevice
) {
    override fun toString(): String = "$name ($address)"
}

enum class ConnectionPhase {
    DISCONNECTED,
    CONNECTING,
    HANDSHAKING,
    INITIALIZING,
    READY
}

data class LogEntry(
    val timestamp: String,
    val direction: String,
    val hex: String,
    val ascii: String,
    val note: String,
    val isPeriodicNoise: Boolean
)

/**
 * Manages Bluetooth Classic SPP socket lifecycle, Chapter 4 handshake & init with ACK waits,
 * 2.5s FF C0 keepalive, safe slew timer/5B auto-stop, and measurement commands.
 */
class S5BluetoothClient(private val appContext: Context) {

    interface Listener {
        fun onPhaseChanged(phase: ConnectionPhase, detail: String)
        fun onStatusUpdated(snapshot: S5StatusSnapshot)
        fun onDeviceInfoReceived(info: String)
        fun onSlewStateChanged(slewing: Boolean, summary: String)
        fun onLogAdded(entry: LogEntry)
        fun onError(message: String)
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private val streamParser = S5StreamParser()
    private val statusTracker = S5StatusTracker()

    private val writeLock = Any()
    private val stateLock = Any()
    private val isDisconnecting = AtomicBoolean(false)

    @Volatile
    private var socket: BluetoothSocket? = null

    @Volatile
    private var connectingSocket: BluetoothSocket? = null

    @Volatile
    private var inputStream: InputStream? = null

    @Volatile
    private var outputStream: OutputStream? = null

    @Volatile
    private var phase: ConnectionPhase = ConnectionPhase.DISCONNECTED

    @Volatile
    private var slewing: Boolean = false

    @Volatile
    private var listener: Listener? = null

    private var txExecutor = Executors.newSingleThreadExecutor()
    private var scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

    private var keepaliveFuture: ScheduledFuture<*>? = null
    private var slewStopFuture: ScheduledFuture<*>? = null
    private var measureTimeoutFuture: ScheduledFuture<*>? = null

    @Volatile
    private var awaitingMeasureResult: Boolean = false

    @Volatile
    private var sawActiveEdmDuringMeasure: Boolean = false

    private val ackLock = Any()
    private var pendingAckCmd: Int? = null
    private var pendingAckLatch: CountDownLatch? = null
    private var pendingAckResult: S5Ack? = null

    fun setListener(listener: Listener?) {
        this.listener = listener
    }

    fun getCurrentPhase(): ConnectionPhase = phase

    fun isConnected(): Boolean = phase != ConnectionPhase.DISCONNECTED && socket?.isConnected == true

    fun hasConnectPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            appContext.checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    fun getBluetoothAdapter(): BluetoothAdapter? {
        val manager = appContext.getSystemService(BluetoothManager::class.java)
        return manager?.adapter
    }

    @SuppressLint("MissingPermission")
    fun getPairedDevices(): List<PairedDeviceItem> {
        if (!hasConnectPermission()) return emptyList()
        val adapter = getBluetoothAdapter() ?: return emptyList()
        val devices = try {
            adapter.bondedDevices ?: emptySet()
        } catch (_: SecurityException) {
            emptySet()
        }
        return devices.map { device ->
            val safeName = try {
                device.name?.takeIf { it.isNotBlank() } ?: "名称不明"
            } catch (_: SecurityException) {
                "名称取得不可"
            }
            PairedDeviceItem(
                name = safeName,
                address = device.address ?: "00:00:00:00:00:00",
                device = device
            )
        }.sortedWith(
            compareByDescending<PairedDeviceItem> { it.name.contains("36610038") }
                .thenBy { it.name }
                .thenBy { it.address }
        )
    }

    @SuppressLint("MissingPermission")
    fun connect(item: PairedDeviceItem) {
        if (!hasConnectPermission()) {
            notifyError("BLUETOOTH_CONNECT 権限がありません")
            return
        }
        val adapter = getBluetoothAdapter()
        if (adapter == null || !adapter.isEnabled) {
            notifyError("Bluetooth がオフです。端末の設定でオンにしてください")
            return
        }

        Thread({
            synchronized(stateLock) {
                if (phase != ConnectionPhase.DISCONNECTED) {
                    disconnectInternal("再接続のため切断", sendStopFirst = true)
                }
                ensureExecutorsActive()
                isDisconnecting.set(false)
                streamParser.reset()
                statusTracker.reset()
                updatePhase(ConnectionPhase.CONNECTING, "${item.name} にSPP接続中...")
            }

            try {
                // Only call cancelDiscovery on pre-Android 12 where BLUETOOTH_ADMIN is declared;
                // Android 12+ would throw SecurityException without BLUETOOTH_SCAN.
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                    try {
                        adapter.cancelDiscovery()
                    } catch (_: SecurityException) {
                        // ignore
                    }
                }

                val btSocket = openSppSocket(item.device)
                synchronized(stateLock) {
                    if (isDisconnecting.get()) {
                        try {
                            btSocket.close()
                        } catch (_: IOException) {
                        }
                        return@Thread
                    }
                    socket = btSocket
                    inputStream = btSocket.inputStream
                    outputStream = btSocket.outputStream
                }

                logSystem("SPP接続完了: ${item.name} [${item.address}]")

                // Start RX reader thread
                val readerThread = Thread({ runReceiveLoop(btSocket) }, "S5-RX-Reader")
                readerThread.isDaemon = true
                readerThread.start()

                // Perform Chapter 4 handshake & initialization sequence
                runHandshakeAndInit()
            } catch (e: Exception) {
                if (!isDisconnecting.get()) {
                    val msg = "接続失敗: ${e.message ?: e.javaClass.simpleName}"
                    logSystem(msg)
                    notifyError(msg)
                    disconnectInternal(msg, sendStopFirst = false)
                }
            }
        }, "S5-Connect-Init").start()
    }

    @SuppressLint("MissingPermission")
    private fun openSppSocket(device: BluetoothDevice): BluetoothSocket {
        try {
            val secureSocket = device.createRfcommSocketToServiceRecord(S5Protocol.SPP_UUID)
            connectingSocket = secureSocket
            secureSocket.connect()
            connectingSocket = null
            return secureSocket
        } catch (firstErr: IOException) {
            connectingSocket = null
            if (isDisconnecting.get()) throw firstErr
            logSystem("通常SPP接続失敗 (${firstErr.message})、Insecure SPPで再試行します")
            val insecureSocket = device.createInsecureRfcommSocketToServiceRecord(S5Protocol.SPP_UUID)
            connectingSocket = insecureSocket
            insecureSocket.connect()
            connectingSocket = null
            return insecureSocket
        }
    }

    private fun runHandshakeAndInit() {
        if (isDisconnecting.get()) return
        updatePhase(ConnectionPhase.HANDSHAKING, "ハンドシェイク送信中 (1/3)...")

        S5Protocol.HANDSHAKE_FRAMES.forEachIndexed { idx, frame ->
            if (isDisconnecting.get()) return
            updatePhase(
                ConnectionPhase.HANDSHAKING,
                "ハンドシェイク送信中 (${idx + 1}/${S5Protocol.HANDSHAKE_FRAMES.size})..."
            )
            sendRawFrame("TX HS-${idx + 1}", frame)
            Thread.sleep(280L)
        }

        // Chapter 4 notes a pause between handshake and initialization
        Thread.sleep(600L)

        val initList = S5Protocol.buildInitCommands()
        initList.forEachIndexed { idx, cmd ->
            if (isDisconnecting.get()) return
            updatePhase(
                ConnectionPhase.INITIALIZING,
                "初期化コマンド ${idx + 1}/${initList.size} (CMD ${cmd.label})..."
            )
            val ack = sendAndWaitAck(
                tag = "TX INIT-${cmd.label}",
                frame = cmd.frame,
                expectedCmd = cmd.expectedCmd,
                timeoutMs = 1_500L
            )
            if (cmd.expectedCmd == 0xA0) {
                // CMD A0 switches status frame angle scale from 1e-4 gon to 1e-6 gon
                statusTracker.resetAngleBaseline()
            }
            if (ack == null) {
                logSystem("警告: CMD ${cmd.label} の ACK(80 00) がタイムアウトしました")
            } else if (!ack.isSuccess) {
                logSystem(
                    "警告: CMD ${cmd.label} 応答ステータス=0x%02X (00以外)"
                        .format(Locale.US, ack.statusByte)
                )
            } else if (cmd.expectedCmd == 0xAD && ack.data.isNotEmpty()) {
                val info = S5Protocol.toAsciiPreview(ack.data)
                    .replace(Regex("\\.{2,}"), " ")
                    .trim()
                if (info.isNotEmpty()) {
                    mainHandler.post { listener?.onDeviceInfoReceived(info) }
                }
            }
            Thread.sleep(50L)
        }

        if (isDisconnecting.get()) return

        // Start 2.5s FF C0 keepalive after init completes
        startKeepaliveLoop()
        updatePhase(ConnectionPhase.READY, "接続完了 (Keepalive 2.5秒周期 稼働中)")
        logSystem("初期化完了 — キープアライブ (FF C0 / 2.5s) を開始しました")
    }

    private fun startKeepaliveLoop() {
        keepaliveFuture?.cancel(false)
        keepaliveFuture = scheduler.scheduleAtFixedRate(
            {
                if (isDisconnecting.get() || phase != ConnectionPhase.READY) return@scheduleAtFixedRate
                try {
                    sendRawFrame("TX KA", S5Protocol.KEEPALIVE_FRAME, isPeriodic = true)
                } catch (e: Exception) {
                    val errMsg = "キープアライブ送信エラー: ${e.message}"
                    logSystem(errMsg)
                    notifyError(errMsg)
                    disconnectInternal(errMsg, sendStopFirst = true)
                }
            },
            S5Protocol.KEEPALIVE_INTERVAL_MS,
            S5Protocol.KEEPALIVE_INTERVAL_MS,
            TimeUnit.MILLISECONDS
        )
    }

    private fun sendAndWaitAck(
        tag: String,
        frame: ByteArray,
        expectedCmd: Int,
        timeoutMs: Long
    ): S5Ack? {
        val latch = CountDownLatch(1)
        synchronized(ackLock) {
            pendingAckCmd = expectedCmd
            pendingAckLatch = latch
            pendingAckResult = null
        }

        sendRawFrame(tag, frame)
        latch.await(timeoutMs, TimeUnit.MILLISECONDS)

        return synchronized(ackLock) {
            val result = pendingAckResult
            pendingAckCmd = null
            pendingAckLatch = null
            pendingAckResult = null
            result
        }
    }

    private fun runReceiveLoop(btSocket: BluetoothSocket) {
        val buf = ByteArray(1024)
        try {
            val stream = btSocket.inputStream
            while (!isDisconnecting.get() && btSocket.isConnected) {
                val read = stream.read(buf)
                if (read < 0) {
                    throw IOException("リモート機器が接続を閉じました (EOF)")
                }
                if (read == 0) continue

                val packets = streamParser.feed(buf, read)
                for (packet in packets) {
                    when (packet) {
                        is ParsedPacket.StatusFrame -> handleStatusFrame(packet.raw)
                        is ParsedPacket.DelimitedMessage -> handleDelimitedMessage(packet.raw)
                        is ParsedPacket.UnframedNoise -> {
                            emitLog(
                                direction = "RX",
                                bytes = packet.raw,
                                note = "未区切り断片 (${packet.raw.size}B)",
                                isPeriodicNoise = false
                            )
                        }
                    }
                }
            }
        } catch (e: Exception) {
            if (!isDisconnecting.get()) {
                val msg = "受信エラー / 切断検知: ${e.message ?: e.javaClass.simpleName}"
                logSystem(msg)
                notifyError(msg)
                disconnectInternal(msg, sendStopFirst = true)
            }
        }
    }

    private fun handleStatusFrame(frame: ByteArray) {
        val snapshot = statusTracker.processStatusFrame(frame)
        val note = buildString {
            append("状態69B seq=${snapshot.seq} st=%04X".format(Locale.US, snapshot.statusFlags))
            if (!snapshot.angleAccepted) {
                append(" [角度飛び>=40M破棄]")
            }
            if (snapshot.measurementUpdated) {
                append(" [測距更新 dist=${snapshot.measuredDistRaw} aux=${snapshot.auxValue}]")
            }
        }
        emitLog(
            direction = "RX",
            bytes = frame,
            note = note,
            isPeriodicNoise = true
        )

        if (awaitingMeasureResult) {
            if ((snapshot.statusFlags and 0xFF00) == 0x0300) {
                sawActiveEdmDuringMeasure = true
            }
            val finishedByEdmFlag = sawActiveEdmDuringMeasure &&
                (snapshot.statusFlags and 0xFF00) != 0x0300
            if (snapshot.measurementUpdated || finishedByEdmFlag) {
                awaitingMeasureResult = false
                sawActiveEdmDuringMeasure = false
                measureTimeoutFuture?.cancel(false)
                scheduleMeasureDoneMode02("測距結果受信")
            }
        }

        mainHandler.post { listener?.onStatusUpdated(snapshot) }
    }

    private fun handleDelimitedMessage(frame: ByteArray) {
        if (frame.size == 2 &&
            frame[0] == 0xFF.toByte() &&
            frame[1] == S5Protocol.FRAME_DELIMITER
        ) {
            emitLog("RX", frame, "Keepaliveエコー (FF C0)", isPeriodicNoise = true)
            return
        }

        val ack = parseS5Ack(frame)
        if (ack != null) {
            val cmdHex = "%02X".format(Locale.US, ack.cmd)
            val stHex = "%02X".format(Locale.US, ack.statusByte)
            val note = if (ack.isSuccess) {
                "ACK OK CMD=$cmdHex"
            } else {
                "ACK CMD=$cmdHex status=$stHex (非00)"
            }
            emitLog("RX", frame, note, isPeriodicNoise = false)

            synchronized(ackLock) {
                if (pendingAckCmd == ack.cmd && pendingAckLatch != null) {
                    pendingAckResult = ack
                    pendingAckLatch?.countDown()
                }
            }
            if (ack.cmd == 0xAD && ack.isSuccess && ack.data.isNotEmpty()) {
                val info = S5Protocol.toAsciiPreview(ack.data)
                    .replace(Regex("\\.{2,}"), " ")
                    .trim()
                if (info.isNotEmpty()) {
                    mainHandler.post { listener?.onDeviceInfoReceived(info) }
                }
            }
            return
        }

        if (isEightBytePeriodicFrame(frame)) {
            emitLog("RX", frame, "周期8Bフレーム (仕様書1.4: 無視可)", isPeriodicNoise = true)
            return
        }

        emitLog("RX", frame, "C0区切りメッセージ (${frame.size}B)", isPeriodicNoise = false)
    }

    /**
     * Sends CMD 73 with clamped speed & hold time, then schedules automatic CMD 5B stop.
     */
    fun startSlew(rawHSpeed: Int, rawVSpeed: Int, rawDurationMs: Long) {
        if (phase != ConnectionPhase.READY) {
            notifyError("初期化完了後に旋回を実行してください")
            return
        }
        val hSpeed = S5Protocol.clampSpeed(rawHSpeed)
        val vSpeed = S5Protocol.clampSpeed(rawVSpeed)
        val durationMs = S5Protocol.clampDurationMs(rawDurationMs)

        txExecutor.execute {
            try {
                slewStopFuture?.cancel(false)
                val frame = S5Protocol.buildDriveCommand(hSpeed, vSpeed)
                slewing = true
                mainHandler.post {
                    listener?.onSlewStateChanged(true, "旋回中: H=$hSpeed V=$vSpeed (${durationMs}ms)")
                }
                sendRawFrame("TX SLEW-73", frame)
                logSystem("旋回開始: H=$hSpeed, V=$vSpeed, 自動停止タイマー=${durationMs}ms")

                slewStopFuture = scheduler.schedule(
                    {
                        if (!txExecutor.isShutdown) {
                            txExecutor.execute {
                                executeTimedStop()
                            }
                        }
                    },
                    durationMs,
                    TimeUnit.MILLISECONDS
                )
            } catch (e: Exception) {
                slewing = false
                mainHandler.post { listener?.onSlewStateChanged(false, "旋回エラー") }
                try {
                    sendStopSafeInternal("TX STOP-ERR", 2)
                } catch (_: Exception) {
                }
                notifyError("旋回コマンド送信失敗: ${e.message}")
            }
        }
    }

    private fun executeTimedStop() {
        if (!isConnected()) {
            slewing = false
            mainHandler.post { listener?.onSlewStateChanged(false, "停止") }
            return
        }
        try {
            // Chapter 3: send 5B at end of duration, plus safety follow-up 5B
            sendStopSafeInternal("TX AUTO-STOP", 2)
            logSystem("タイマー満了により自動停止 (5B) を送信しました")
        } catch (e: Exception) {
            notifyError("自動停止 (5B) の送信に失敗しました: ${e.message}")
        } finally {
            slewing = false
            mainHandler.post { listener?.onSlewStateChanged(false, "停止済 (5B送信)") }
        }
    }

    /**
     * Emergency / manual STOP button: sends CMD 5B 3 times consecutively anytime while connected.
     */
    fun emergencyStopThreeTimes(reason: String = "停止ボタン押下") {
        slewStopFuture?.cancel(false)
        if (!isConnected() || txExecutor.isShutdown) {
            slewing = false
            mainHandler.post { listener?.onSlewStateChanged(false, "未接続") }
            return
        }
        txExecutor.execute {
            try {
                logSystem("停止実行 ($reason): 5B を3回連続送信します")
                sendStopSafeInternal("TX STOP", 3)
            } catch (e: Exception) {
                notifyError("停止コマンド (5B) 送信エラー: ${e.message}")
            } finally {
                slewing = false
                mainHandler.post { listener?.onSlewStateChanged(false, "緊急停止送信済 (5B×3)") }
            }
        }
    }

    /**
     * Lifecycle safety hook for onStop/onDestroy: immediately stops any active slew and sends 5B.
     */
    fun sendSafetyStopOnPause(reason: String) {
        slewStopFuture?.cancel(false)
        if (!isConnected() || txExecutor.isShutdown) return
        txExecutor.execute {
            try {
                sendStopSafeInternal("TX SAFETY-STOP", 2)
                logSystem("安全停止 ($reason): 5B を送信しました")
            } catch (_: Exception) {
            } finally {
                slewing = false
                mainHandler.post { listener?.onSlewStateChanged(false, "安全停止済 (5B)") }
            }
        }
    }

    /**
     * Runs the capture-verified measurement sequence:
     * 1) CMD 99 (01 01 02 01) + ACK
     * 2) CMD 69 (02) + ACK
     * 3) After status frame updates (or 5s fallback), CMD 99 (02 01 02 01) + ACK
     */
    fun startMeasure() {
        if (phase != ConnectionPhase.READY) {
            notifyError("初期化完了後に測距を実行してください")
            return
        }
        if (txExecutor.isShutdown) return
        txExecutor.execute {
            try {
                measureTimeoutFuture?.cancel(false)
                val prepAck = sendAndWaitAck(
                    tag = "TX MEAS-PREP-99",
                    frame = S5Protocol.MEASURE_PREP_MODE_01,
                    expectedCmd = 0x99,
                    timeoutMs = 1_500L
                )
                if (prepAck == null || !prepAck.isSuccess) {
                    logSystem("警告: 測距前準備 CMD 99(01) の ACK が正常応答しませんでした")
                }
                Thread.sleep(150L)

                sawActiveEdmDuringMeasure = false
                awaitingMeasureResult = true
                measureTimeoutFuture = scheduler.schedule(
                    {
                        if (awaitingMeasureResult) {
                            awaitingMeasureResult = false
                            sawActiveEdmDuringMeasure = false
                            scheduleMeasureDoneMode02("待機タイムアウト")
                        }
                    },
                    5_000L,
                    TimeUnit.MILLISECONDS
                )

                val measAck = sendAndWaitAck(
                    tag = "TX MEAS-69",
                    frame = S5Protocol.MEASURE_COMMAND,
                    expectedCmd = 0x69,
                    timeoutMs = 1_500L
                )
                if (measAck == null || !measAck.isSuccess) {
                    logSystem("警告: 測距開始 CMD 69(02) の ACK が正常応答しませんでした")
                } else {
                    logSystem("測距開始 (CMD 99(01) -> CMD 69(02)) ACK受信 — 測距結果待機中")
                }
            } catch (e: Exception) {
                awaitingMeasureResult = false
                sawActiveEdmDuringMeasure = false
                measureTimeoutFuture?.cancel(false)
                notifyError("測距コマンド送信失敗: ${e.message}")
            }
        }
    }

    private fun scheduleMeasureDoneMode02(reason: String) {
        if (!isConnected() || isDisconnecting.get() || txExecutor.isShutdown) return
        txExecutor.execute {
            if (!isConnected() || isDisconnecting.get()) return@execute
            try {
                val doneAck = sendAndWaitAck(
                    tag = "TX MEAS-DONE-99",
                    frame = S5Protocol.MEASURE_DONE_MODE_02,
                    expectedCmd = 0x99,
                    timeoutMs = 1_500L
                )
                if (doneAck != null && doneAck.isSuccess) {
                    logSystem("測距後処理 (CMD 99(02)) 完了 ($reason)")
                } else {
                    logSystem("警告: 測距後処理 CMD 99(02) の ACK がタイムアウトしました ($reason)")
                }
            } catch (_: Exception) {
            }
        }
    }

    fun disconnect(reason: String = "ユーザー操作による切断") {
        Thread({
            disconnectInternal(reason, sendStopFirst = true)
        }, "S5-Disconnect").start()
    }

    private fun disconnectInternal(reason: String, sendStopFirst: Boolean) {
        if (!isDisconnecting.compareAndSet(false, true)) {
            return
        }
        awaitingMeasureResult = false
        sawActiveEdmDuringMeasure = false
        measureTimeoutFuture?.cancel(false)
        slewStopFuture?.cancel(false)
        keepaliveFuture?.cancel(false)

        synchronized(ackLock) {
            pendingAckCmd = null
            pendingAckLatch?.countDown()
            pendingAckLatch = null
        }

        if (sendStopFirst && socket?.isConnected == true) {
            try {
                sendRawFrame("TX DISCONNECT-STOP", S5Protocol.STOP_COMMAND)
                Thread.sleep(60L)
            } catch (_: Exception) {
            }
        }

        slewing = false
        try {
            inputStream?.close()
        } catch (_: IOException) {
        }
        try {
            outputStream?.close()
        } catch (_: IOException) {
        }
        try {
            connectingSocket?.close()
        } catch (_: IOException) {
        }
        try {
            socket?.close()
        } catch (_: IOException) {
        }

        inputStream = null
        outputStream = null
        connectingSocket = null
        socket = null
        streamParser.reset()
        updatePhase(ConnectionPhase.DISCONNECTED, "未接続 ($reason)")
        mainHandler.post { listener?.onSlewStateChanged(false, "未接続") }
        logSystem("切断完了: $reason")
    }

    fun shutdown() {
        disconnectInternal("アプリ終了", sendStopFirst = true)
        txExecutor.shutdownNow()
        scheduler.shutdownNow()
    }

    private fun sendStopSafeInternal(prefix: String, count: Int) {
        for (i in 1..count) {
            sendRawFrame("$prefix ($i/$count)", S5Protocol.STOP_COMMAND)
            if (i < count) {
                Thread.sleep(60L)
            }
        }
    }

    private fun sendRawFrame(tag: String, bytes: ByteArray, isPeriodic: Boolean = false) {
        synchronized(writeLock) {
            val out = outputStream ?: throw IOException("送信ストリームが開いていません")
            out.write(bytes)
            out.flush()
        }
        emitLog("TX", bytes, tag, isPeriodicNoise = isPeriodic)
    }

    private fun ensureExecutorsActive() {
        if (txExecutor.isShutdown) {
            txExecutor = Executors.newSingleThreadExecutor()
        }
        if (scheduler.isShutdown) {
            scheduler = Executors.newSingleThreadScheduledExecutor()
        }
    }

    private fun updatePhase(newPhase: ConnectionPhase, detail: String) {
        phase = newPhase
        mainHandler.post { listener?.onPhaseChanged(newPhase, detail) }
    }

    private fun logSystem(message: String) {
        val entry = LogEntry(
            timestamp = nowString(),
            direction = "SYS",
            hex = "",
            ascii = "",
            note = message,
            isPeriodicNoise = false
        )
        mainHandler.post { listener?.onLogAdded(entry) }
    }

    private fun emitLog(
        direction: String,
        bytes: ByteArray,
        note: String,
        isPeriodicNoise: Boolean
    ) {
        val entry = LogEntry(
            timestamp = nowString(),
            direction = direction,
            hex = S5Protocol.toHexString(bytes),
            ascii = S5Protocol.toAsciiPreview(bytes),
            note = note,
            isPeriodicNoise = isPeriodicNoise
        )
        mainHandler.post { listener?.onLogAdded(entry) }
    }

    private fun notifyError(message: String) {
        mainHandler.post { listener?.onError(message) }
    }

    private fun nowString(): String {
        val fmt = SimpleDateFormat("HH:mm:ss.SSS", Locale.US)
        return fmt.format(Date())
    }
}
