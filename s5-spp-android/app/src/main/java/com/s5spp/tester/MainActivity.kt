package com.s5spp.tester

import android.Manifest
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import com.s5spp.tester.bluetooth.ConnectionPhase
import com.s5spp.tester.bluetooth.LogEntry
import com.s5spp.tester.bluetooth.PairedDeviceItem
import com.s5spp.tester.bluetooth.S5BluetoothClient
import com.s5spp.tester.protocol.S5Protocol
import com.s5spp.tester.protocol.S5StatusSnapshot
import java.util.Locale

class MainActivity : Activity(), S5BluetoothClient.Listener {

    companion object {
        private const val REQ_BLUETOOTH_CONNECT = 1001
        private const val MAX_LOG_ENTRIES = 1_500
    }

    private lateinit var client: S5BluetoothClient

    // UI State
    private var pairedDevices: List<PairedDeviceItem> = emptyList()
    private var selectedDevice: PairedDeviceItem? = null
    private val logEntries = ArrayList<LogEntry>(256)
    private var showPeriodicLogs = true
    private var awaitingMeasurement = false
    private var sawActiveEdmUi = false

    // Header & Permission Views
    private lateinit var phaseText: TextView
    private lateinit var deviceInfoText: TextView
    private lateinit var permissionCard: LinearLayout

    // Connection Views
    private lateinit var deviceListContainer: LinearLayout
    private lateinit var connectBtn: Button
    private lateinit var disconnectBtn: Button

    // Live Angle & Measurement Views
    private lateinit var curHaText: TextView
    private lateinit var curVaText: TextView
    private lateinit var statusMetaText: TextView

    private lateinit var measBadgeText: TextView
    private lateinit var distRawText: TextView
    private lateinit var distDiv1000Text: TextView
    private lateinit var distDiv10000Text: TextView
    private lateinit var measAuxText: TextView
    private lateinit var measAnglesText: TextView

    // Slew & Measure Controls
    private lateinit var hSpeedInput: EditText
    private lateinit var vSpeedInput: EditText
    private lateinit var durationInput: EditText
    private lateinit var slewStartBtn: Button
    private lateinit var emergencyStopBtn: Button
    private lateinit var slewStateText: TextView
    private lateinit var measureBtn: Button

    // Log Views
    private lateinit var showPeriodicCheck: CheckBox
    private lateinit var logCountText: TextView
    private lateinit var logScrollView: ScrollView
    private lateinit var logTextView: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        client = S5BluetoothClient(applicationContext)
        client.setListener(this)

        setContentView(buildUi())
        updatePermissionAndDeviceList()
        updateButtonStates(ConnectionPhase.DISCONNECTED)
    }

    override fun onResume() {
        super.onResume()
        updatePermissionAndDeviceList()
    }

    override fun onStop() {
        super.onStop()
        // Chapter 5 mandatory safety: always send 5B when screen closes / goes background
        client.sendSafetyStopOnPause("画面停止(onStop)")
    }

    override fun onDestroy() {
        client.setListener(null)
        client.shutdown()
        super.onDestroy()
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQ_BLUETOOTH_CONNECT) {
            val granted = grantResults.isNotEmpty() &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED
            if (granted) {
                Toast.makeText(this, "Bluetooth接続権限が許可されました", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(
                    this,
                    "ペアリング済み機器の一覧取得・接続には権限が必要です",
                    Toast.LENGTH_LONG
                ).show()
            }
            updatePermissionAndDeviceList()
        }
    }

    // -------------------------------------------------------------------------
    // S5BluetoothClient.Listener
    // -------------------------------------------------------------------------

    override fun onPhaseChanged(phase: ConnectionPhase, detail: String) {
        phaseText.text = detail
        val bgColor = when (phase) {
            ConnectionPhase.READY -> "#DCFCE7"
            ConnectionPhase.CONNECTING,
            ConnectionPhase.HANDSHAKING,
            ConnectionPhase.INITIALIZING -> "#FEF3C7"
            ConnectionPhase.DISCONNECTED -> "#F1F5F9"
        }
        val fgColor = when (phase) {
            ConnectionPhase.READY -> "#166534"
            ConnectionPhase.CONNECTING,
            ConnectionPhase.HANDSHAKING,
            ConnectionPhase.INITIALIZING -> "#92400E"
            ConnectionPhase.DISCONNECTED -> "#334155"
        }
        phaseText.background = roundedBox(bgColor, "#CBD5E1", 8)
        phaseText.setTextColor(Color.parseColor(fgColor))
        if (phase == ConnectionPhase.DISCONNECTED) {
            awaitingMeasurement = false
            sawActiveEdmUi = false
            deviceInfoText.visibility = View.GONE
        }
        updateButtonStates(phase)
    }

    override fun onDeviceInfoReceived(info: String) {
        deviceInfoText.text = "機器情報 (AD): $info"
        deviceInfoText.visibility = View.VISIBLE
    }

    override fun onStatusUpdated(snapshot: S5StatusSnapshot) {
        val ha = snapshot.currentHaRaw
        val va = snapshot.currentVaRaw
        if (ha != null && va != null) {
            curHaText.text = "水平角 (HA): ${S5Protocol.formatGon(ha)}  (raw: $ha)"
            curVaText.text = "鉛直角 (VA): ${S5Protocol.formatGon(va)}  (raw: $va)"
        }
        val angleFilterNote = if (snapshot.angleAccepted) "採用" else "飛び破棄"
        val stHex = "%04X".format(Locale.US, snapshot.statusFlags)
        statusMetaText.text =
            "状態seq: #${snapshot.seq} | st=$stHex | 判定: $angleFilterNote | 飛び破棄累計: ${snapshot.discardedAngleCount}回"

        if (awaitingMeasurement && (snapshot.statusFlags and 0xFF00) == 0x0300) {
            sawActiveEdmUi = true
        }
        val finishedByStatus = awaitingMeasurement && sawActiveEdmUi &&
            (snapshot.statusFlags and 0xFF00) != 0x0300

        if (snapshot.measurementValid) {
            val d = snapshot.measuredDistRaw
            distRawText.text = d.toString()
            distDiv1000Text.text = String.format(Locale.US, "%.3f", d / 1000.0)
            distDiv10000Text.text = String.format(Locale.US, "%.4f", d / 10000.0)
            measAuxText.text = "補助値: ${snapshot.auxValue}"
            measAnglesText.text =
                "測距時 HA: ${S5Protocol.formatGon(snapshot.measuredHaRaw)}  /  VA: ${S5Protocol.formatGon(snapshot.measuredVaRaw)}"

            if (snapshot.measurementUpdated || finishedByStatus) {
                if (awaitingMeasurement) {
                    awaitingMeasurement = false
                    sawActiveEdmUi = false
                    measBadgeText.text = "新規測距結果を受信しました"
                    measBadgeText.background = roundedBox("#DCFCE7", "#86EFAC", 6)
                    measBadgeText.setTextColor(Color.parseColor("#166534"))
                } else {
                    measBadgeText.text = "状態フレームより測距値更新"
                    measBadgeText.background = roundedBox("#DBEAFE", "#93C5FD", 6)
                    measBadgeText.setTextColor(Color.parseColor("#1E40AF"))
                }
            }
        }
    }

    override fun onSlewStateChanged(slewing: Boolean, summary: String) {
        slewStateText.text = "旋回状態: $summary"
        slewStartBtn.isEnabled = !slewing && client.getCurrentPhase() == ConnectionPhase.READY
    }

    override fun onLogAdded(entry: LogEntry) {
        if (logEntries.size >= MAX_LOG_ENTRIES) {
            logEntries.removeAt(0)
        }
        logEntries.add(entry)
        renderLogs()
    }

    override fun onError(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_LONG).show()
    }

    // -------------------------------------------------------------------------
    // Actions & Safety Dialogs
    // -------------------------------------------------------------------------

    private fun updatePermissionAndDeviceList() {
        val granted = client.hasConnectPermission()
        permissionCard.visibility = if (granted) View.GONE else View.VISIBLE

        pairedDevices = if (granted) client.getPairedDevices() else emptyList()
        if (selectedDevice != null && pairedDevices.none { it.address == selectedDevice?.address }) {
            selectedDevice = null
        }
        if (selectedDevice == null && pairedDevices.isNotEmpty()) {
            selectedDevice = pairedDevices.first()
        }
        renderPairedDeviceList()
    }

    private fun requestBtConnectPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            requestPermissions(arrayOf(Manifest.permission.BLUETOOTH_CONNECT), REQ_BLUETOOTH_CONNECT)
        }
    }

    private fun renderPairedDeviceList() {
        deviceListContainer.removeAllViews()
        if (!client.hasConnectPermission()) {
            deviceListContainer.addView(makeMutedNote("Bluetooth権限を許可するとペアリング済み機器が表示されます。"))
            return
        }
        val adapter = client.getBluetoothAdapter()
        if (adapter == null) {
            deviceListContainer.addView(makeMutedNote("この端末はBluetoothに対応していません。"))
            return
        }
        if (!adapter.isEnabled) {
            deviceListContainer.addView(makeMutedNote("端末のBluetoothをONにして「更新」を押してください。"))
            return
        }
        if (pairedDevices.isEmpty()) {
            deviceListContainer.addView(makeMutedNote("ペアリング済み機器がありません。OSのBluetooth設定からS5をペアリングしてください。"))
            return
        }

        for (item in pairedDevices) {
            val isSelected = selectedDevice?.address == item.address
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(10), dp(12), dp(10))
                background = roundedBox(
                    if (isSelected) "#EFF6FF" else "#FFFFFF",
                    if (isSelected) "#2563EB" else "#CBD5E1",
                    8
                )
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { bottomMargin = dp(6) }
                setOnClickListener {
                    selectedDevice = item
                    renderPairedDeviceList()
                }
            }
            val title = TextView(this).apply {
                text = (if (isSelected) "● " else "○ ") + item.name
                textSize = 14f
                setTypeface(null, Typeface.BOLD)
                setTextColor(Color.parseColor(if (isSelected) "#1D4ED8" else "#0F172A"))
            }
            val addr = TextView(this).apply {
                text = "MAC: ${item.address}"
                textSize = 12f
                typeface = Typeface.MONOSPACE
                setTextColor(Color.parseColor("#475569"))
            }
            row.addView(title)
            row.addView(addr)
            deviceListContainer.addView(row)
        }
    }

    private fun confirmAndStartSlew() {
        val rawH = hSpeedInput.text.toString().trim().toIntOrNull() ?: 0
        val rawV = vSpeedInput.text.toString().trim().toIntOrNull() ?: 0
        val rawDur = durationInput.text.toString().trim().toLongOrNull() ?: S5Protocol.DEFAULT_SLEW_DURATION_MS

        val clampedH = S5Protocol.clampSpeed(rawH)
        val clampedV = S5Protocol.clampSpeed(rawV)
        val clampedDur = S5Protocol.clampDurationMs(rawDur)

        // Reflect clamped values visibly
        hSpeedInput.setText(clampedH.toString())
        vSpeedInput.setText(clampedV.toString())
        durationInput.setText(clampedDur.toString())

        if (clampedH == 0 && clampedV == 0) {
            Toast.makeText(this, "水平速度または鉛直速度に0以外の値を指定してください", Toast.LENGTH_SHORT).show()
            return
        }

        AlertDialog.Builder(this)
            .setTitle("安全確認 — 旋回開始 (CMD 73)")
            .setMessage(
                "以下の設定でトータルステーションを旋回させます:\n" +
                    "・水平速度: $clampedH （上限 ±${S5Protocol.MAX_SLEW_SPEED}）\n" +
                    "・鉛直速度: $clampedV （上限 ±${S5Protocol.MAX_SLEW_SPEED}）\n" +
                    "・保持時間: $clampedDur ms（上限 ${S5Protocol.MAX_SLEW_DURATION_MS} ms）\n" +
                    "　※保持時間経過後に自動で停止(5B)を送信します\n\n" +
                    "【必須確認】\n" +
                    "・周囲に人や障害物がないことを確認しましたか？\n" +
                    "・望遠鏡が回転しても接触しない安全を確認しましたか？"
            )
            .setPositiveButton("周囲安全を確認して旋回開始") { _, _ ->
                client.startSlew(clampedH, clampedV, clampedDur)
            }
            .setNegativeButton("キャンセル", null)
            .show()
    }

    private fun confirmAndStartMeasure() {
        AlertDialog.Builder(this)
            .setTitle("安全確認 — 測距開始 (CMD 69)")
            .setMessage(
                "測距準備(99 mode=01) -> 測距コマンド(69 arg=02) -> 完了後復帰(99 mode=02) を送信します。\n\n" +
                    "【必須確認】\n" +
                    "・周囲に人や障害物がないことを確認しましたか？\n" +
                    "・レーザーが出ます。人の目や強い反射物に向けていないことを確認しましたか？"
            )
            .setPositiveButton("安全を確認して測距開始") { _, _ ->
                awaitingMeasurement = true
                sawActiveEdmUi = false
                measBadgeText.text = "測距中 (CMD 99->69 送信済 / 結果待機中)..."
                measBadgeText.background = roundedBox("#FEF3C7", "#FCD34D", 6)
                measBadgeText.setTextColor(Color.parseColor("#92400E"))
                client.startMeasure()
            }
            .setNegativeButton("キャンセル", null)
            .show()
    }

    private fun updateButtonStates(phase: ConnectionPhase) {
        val disconnected = phase == ConnectionPhase.DISCONNECTED
        val ready = phase == ConnectionPhase.READY
        connectBtn.isEnabled = disconnected
        disconnectBtn.isEnabled = !disconnected
        slewStartBtn.isEnabled = ready
        measureBtn.isEnabled = ready
        emergencyStopBtn.isEnabled = !disconnected && phase != ConnectionPhase.CONNECTING
    }

    private fun buildLogText(forShare: Boolean): String {
        val visible = if (forShare || showPeriodicLogs) {
            logEntries
        } else {
            logEntries.filter { !it.isPeriodicNoise }
        }
        val sb = StringBuilder()
        for (e in visible) {
            sb.append(e.timestamp).append(" [").append(e.direction).append("] ")
            if (e.note.isNotEmpty()) {
                sb.append(e.note)
            }
            if (e.hex.isNotEmpty()) {
                sb.append("\n  HEX  : ").append(e.hex)
                sb.append("\n  ASCII: ").append(e.ascii)
            }
            sb.append('\n')
        }
        return sb.toString()
    }

    private fun renderLogs() {
        val visibleCount = if (showPeriodicLogs) {
            logEntries.size
        } else {
            logEntries.count { !it.isPeriodicNoise }
        }
        logCountText.text = "表示: ${visibleCount}件 / 全${logEntries.size}件"
        val atBottom = isLogScrolledToBottom()
        logTextView.text = buildLogText(forShare = false).ifEmpty { "（ログはまだありません）" }
        if (atBottom) {
            logScrollView.post { logScrollView.fullScroll(View.FOCUS_DOWN) }
        }
    }

    private fun isLogScrolledToBottom(): Boolean {
        val child = logScrollView.getChildAt(0) ?: return true
        val diff = child.bottom - (logScrollView.height + logScrollView.scrollY)
        return diff <= dp(32)
    }

    private fun shareLogs() {
        val content = buildLogText(forShare = true)
        if (content.isBlank()) {
            Toast.makeText(this, "共有するログがありません", Toast.LENGTH_SHORT).show()
            return
        }
        val header = buildString {
            append("=== Trimble S5 SPP 通信ログ ===\n")
            selectedDevice?.let { append("対象機器: ${it.name} (${it.address})\n") }
            if (deviceInfoText.visibility == View.VISIBLE) {
                append(deviceInfoText.text).append('\n')
            }
            append("=============================\n\n")
        }
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_SUBJECT, "Trimble S5 SPP 通信ログ")
            putExtra(Intent.EXTRA_TEXT, header + content)
        }
        startActivity(Intent.createChooser(intent, "通信ログを共有"))
    }

    private fun copyLogs() {
        val content = buildLogText(forShare = true)
        if (content.isBlank()) {
            Toast.makeText(this, "コピーするログがありません", Toast.LENGTH_SHORT).show()
            return
        }
        val cm = getSystemService(ClipboardManager::class.java)
        cm?.setPrimaryClip(ClipData.newPlainText("S5 SPP Log", content))
        Toast.makeText(this, "ログをクリップボードにコピーしました", Toast.LENGTH_SHORT).show()
    }

    // -------------------------------------------------------------------------
    // UI Construction (Zero External Libraries — Pure Android Views)
    // -------------------------------------------------------------------------

    private fun buildUi(): View {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#F1F5F9"))
        }

        // Top App Bar
        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#1E293B"))
            setPadding(dp(16), dp(14), dp(16), dp(12))
        }
        topBar.addView(TextView(this).apply {
            text = "Trimble S5 SPP 通信テスター"
            textSize = 18f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.WHITE)
        })
        topBar.addView(TextView(this).apply {
            text = "Bluetooth Classic SPP (非公式仕様準拠・安全確認付き)"
            textSize = 12f
            setTextColor(Color.parseColor("#CBD5E1"))
        })
        root.addView(topBar)

        val outerScroll = ScrollView(this).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(12), dp(12), dp(24))
        }

        // 0. Permission Banner
        permissionCard = makeCard("#FEF2F2", "#FCA5A5").apply {
            addView(TextView(this@MainActivity).apply {
                text = "Android 12以降ではペアリング済み機器への接続に BLUETOOTH_CONNECT 権限が必要です。"
                textSize = 13f
                setTextColor(Color.parseColor("#991B1B"))
            })
            val permBtn = makeActionButton("Bluetooth権限を許可する", "#DC2626", Color.WHITE).apply {
                layoutParams = LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT
                ).apply { topMargin = dp(8) }
                setOnClickListener { requestBtConnectPermission() }
            }
            addView(permBtn)
        }
        content.addView(permissionCard)

        // 1. Connection Card
        val connCard = makeCard("#FFFFFF", "#CBD5E1")
        connCard.addView(makeSectionTitle("1. 接続・ペアリング済み機器 (SPP)"))

        phaseText = TextView(this).apply {
            text = "未接続"
            textSize = 13f
            setTypeface(null, Typeface.BOLD)
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = roundedBox("#F1F5F9", "#CBD5E1", 8)
            setTextColor(Color.parseColor("#334155"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        connCard.addView(phaseText)

        deviceInfoText = TextView(this).apply {
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#0F766E"))
            visibility = View.GONE
            setPadding(0, 0, 0, dp(8))
        }
        connCard.addView(deviceInfoText)

        deviceListContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }
        connCard.addView(deviceListContainer)

        val connBtnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { topMargin = dp(6) }
        }
        val refreshBtn = makeActionButton("更新", "#E2E8F0", Color.parseColor("#0F172A")).apply {
            layoutParams = weightParams(0.8f, marginEnd = dp(6))
            setOnClickListener { updatePermissionAndDeviceList() }
        }
        connectBtn = makeActionButton("接続 (SPP)", "#2563EB", Color.WHITE).apply {
            layoutParams = weightParams(1.2f, marginEnd = dp(6))
            setOnClickListener {
                val target = selectedDevice
                if (target == null) {
                    Toast.makeText(this@MainActivity, "機器を選択してください", Toast.LENGTH_SHORT).show()
                } else {
                    client.connect(target)
                }
            }
        }
        disconnectBtn = makeActionButton("切断", "#475569", Color.WHITE).apply {
            layoutParams = weightParams(0.9f)
            setOnClickListener { client.disconnect("ユーザー操作による切断") }
        }
        connBtnRow.addView(refreshBtn)
        connBtnRow.addView(connectBtn)
        connBtnRow.addView(disconnectBtn)
        connCard.addView(connBtnRow)
        content.addView(connCard)

        // 2. Angle & Distance Readout Card
        val statusCard = makeCard("#FFFFFF", "#CBD5E1")
        statusCard.addView(makeSectionTitle("2. 現在角度・測距値 (SLIP復元 69B状態フレーム)"))

        curHaText = TextView(this).apply {
            text = "水平角 (HA): ---"
            textSize = 15f
            typeface = Typeface.MONOSPACE
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
        }
        curVaText = TextView(this).apply {
            text = "鉛直角 (VA): ---"
            textSize = 15f
            typeface = Typeface.MONOSPACE
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            setPadding(0, dp(2), 0, dp(4))
        }
        statusMetaText = TextView(this).apply {
            text = "状態seq: --- | 飛び破棄累計: 0回"
            textSize = 11.5f
            setTextColor(Color.parseColor("#475569"))
        }
        statusCard.addView(makeLabel("現在水平角 / 現在鉛直角 (1e-6 gon・40,000,000以上の飛び破棄)"))
        statusCard.addView(curHaText)
        statusCard.addView(curVaText)
        statusCard.addView(statusMetaText)

        // Divider
        statusCard.addView(View(this).apply {
            setBackgroundColor(Color.parseColor("#E2E8F0"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(1)
            ).apply {
                topMargin = dp(10)
                bottomMargin = dp(10)
            }
        })

        measBadgeText = TextView(this).apply {
            text = "未測距（距離: 1〜2,000,000 かつ 補助値 < 1000 のとき採用）"
            textSize = 12f
            setPadding(dp(8), dp(5), dp(8), dp(5))
            background = roundedBox("#F1F5F9", "#CBD5E1", 6)
            setTextColor(Color.parseColor("#334155"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        statusCard.addView(measBadgeText)

        // 3 Distance columns (Raw, ÷1000, ÷10000)
        val distGrid = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(6) }
        }
        val col1 = makeDistCell("距離 生値 (0.1mm)").also { distRawText = it.second }
        val col2 = makeDistCell("÷ 1000").also { distDiv1000Text = it.second }
        val col3 = makeDistCell("÷ 10000 (m)").also { distDiv10000Text = it.second }
        distGrid.addView(col1.first, weightParams(1f, marginEnd = dp(6)))
        distGrid.addView(col2.first, weightParams(1f, marginEnd = dp(6)))
        distGrid.addView(col3.first, weightParams(1f))
        statusCard.addView(distGrid)

        measAuxText = TextView(this).apply {
            text = "補助値: ---"
            textSize = 12.5f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#334155"))
        }
        measAnglesText = TextView(this).apply {
            text = "測距時 HA: ---  /  VA: ---"
            textSize = 12f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#334155"))
        }
        statusCard.addView(measAuxText)
        statusCard.addView(measAnglesText)
        content.addView(statusCard)

        // 3. Slew & Emergency Stop Card
        val slewCard = makeCard("#FFFFFF", "#CBD5E1")
        slewCard.addView(makeSectionTitle("3. 旋回 (CMD 73 / 自動停止 5B)"))
        slewCard.addView(makeMutedNote("安全上限: 速度 ±250,000（初期値 150,000） / 保持時間 50〜1,500 ms（初期値 300 ms）"))

        hSpeedInput = makeSignedNumberInput(S5Protocol.DEFAULT_SLEW_SPEED.toString())
        slewCard.addView(makeSpeedRow("水平速度 (符号で向き)", hSpeedInput))

        vSpeedInput = makeSignedNumberInput("0")
        slewCard.addView(makeSpeedRow("鉛直速度 (符号で向き)", vSpeedInput))

        slewCard.addView(makeLabel("保持時間 (ms: 50〜1500)"))
        durationInput = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER
            setText(S5Protocol.DEFAULT_SLEW_DURATION_MS.toString())
            textSize = 15f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = roundedBox("#F8FAFC", "#94A3B8", 6)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        slewCard.addView(durationInput)

        slewStateText = TextView(this).apply {
            text = "旋回状態: 待機中"
            textSize = 12.5f
            setTextColor(Color.parseColor("#475569"))
            setPadding(0, 0, 0, dp(8))
        }
        slewCard.addView(slewStateText)

        slewStartBtn = makeActionButton("旋回開始 (CMD 73 — 確認ダイアログ)", "#D97706", Color.WHITE).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(48)
            ).apply { bottomMargin = dp(8) }
            setOnClickListener { confirmAndStartSlew() }
        }
        slewCard.addView(slewStartBtn)

        emergencyStopBtn = makeActionButton("緊急停止 / STOP (5B × 3回連続送信)", "#DC2626", Color.WHITE).apply {
            textSize = 15f
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(54)
            )
            setOnClickListener { client.emergencyStopThreeTimes("停止ボタン") }
        }
        slewCard.addView(emergencyStopBtn)
        content.addView(slewCard)

        // 4. Measure Card
        val measCard = makeCard("#FFFFFF", "#CBD5E1")
        measCard.addView(makeSectionTitle("4. 測距 (CMD 69 arg=02)"))
        measCard.addView(makeMutedNote("レーザーが照射されます。開始前に安全確認ダイアログが表示されます。"))
        measureBtn = makeActionButton("測距開始 (CMD 69 arg=02 — 確認ダイアログ)", "#0F766E", Color.WHITE).apply {
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(48)
            ).apply { topMargin = dp(8) }
            setOnClickListener { confirmAndStartMeasure() }
        }
        measCard.addView(measureBtn)
        content.addView(measCard)

        // 5. TX/RX Communication Log Card
        val logCard = makeCard("#FFFFFF", "#CBD5E1")
        logCard.addView(makeSectionTitle("5. 送受信ログ (HEX / ASCII)"))

        val logOptionRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(6) }
        }
        showPeriodicCheck = CheckBox(this).apply {
            text = "69B状態・Keepalive等も表示"
            isChecked = true
            textSize = 12.5f
            setOnCheckedChangeListener { _, checked ->
                showPeriodicLogs = checked
                renderLogs()
            }
        }
        logCountText = TextView(this).apply {
            text = "表示: 0件"
            textSize = 11.5f
            gravity = Gravity.END
            setTextColor(Color.parseColor("#475569"))
        }
        logOptionRow.addView(showPeriodicCheck, weightParams(1f))
        logOptionRow.addView(logCountText)
        logCard.addView(logOptionRow)

        val logBtnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(8) }
        }
        val shareBtn = makeActionButton("ログ共有", "#2563EB", Color.WHITE).apply {
            layoutParams = weightParams(1f, marginEnd = dp(6))
            setOnClickListener { shareLogs() }
        }
        val copyBtn = makeActionButton("コピー", "#E2E8F0", Color.parseColor("#0F172A")).apply {
            layoutParams = weightParams(0.8f, marginEnd = dp(6))
            setOnClickListener { copyLogs() }
        }
        val clearBtn = makeActionButton("クリア", "#E2E8F0", Color.parseColor("#0F172A")).apply {
            layoutParams = weightParams(0.8f)
            setOnClickListener {
                logEntries.clear()
                renderLogs()
            }
        }
        logBtnRow.addView(shareBtn)
        logBtnRow.addView(copyBtn)
        logBtnRow.addView(clearBtn)
        logCard.addView(logBtnRow)

        logTextView = TextView(this).apply {
            text = "（ログはまだありません）"
            textSize = 11f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.parseColor("#E2E8F0"))
            setTextIsSelectable(true)
            setPadding(dp(10), dp(10), dp(10), dp(10))
        }
        logScrollView = ScrollView(this).apply {
            background = roundedBox("#0F172A", "#334155", 8)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(260)
            )
            setOnTouchListener { v, event ->
                if (event.action == MotionEvent.ACTION_DOWN || event.action == MotionEvent.ACTION_MOVE) {
                    v.parent?.requestDisallowInterceptTouchEvent(true)
                }
                false
            }
            addView(logTextView)
        }
        logCard.addView(logScrollView)
        content.addView(logCard)

        outerScroll.addView(content)
        root.addView(outerScroll)
        return root
    }

    // -------------------------------------------------------------------------
    // View Helpers
    // -------------------------------------------------------------------------

    private fun makeCard(bgHex: String, borderHex: String): LinearLayout {
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = roundedBox(bgHex, borderHex, 10)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(12) }
        }
    }

    private fun makeSectionTitle(title: String): TextView {
        return TextView(this).apply {
            text = title
            textSize = 15f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
            setPadding(0, 0, 0, dp(8))
        }
    }

    private fun makeLabel(textStr: String): TextView {
        return TextView(this).apply {
            text = textStr
            textSize = 12f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#334155"))
            setPadding(0, dp(4), 0, dp(3))
        }
    }

    private fun makeMutedNote(textStr: String): TextView {
        return TextView(this).apply {
            text = textStr
            textSize = 12f
            setTextColor(Color.parseColor("#64748B"))
        }
    }

    private fun makeActionButton(label: String, bgHex: String, textColor: Int): Button {
        return Button(this).apply {
            text = label
            textSize = 13f
            isAllCaps = false
            setTypeface(null, Typeface.BOLD)
            setTextColor(textColor)
            background = roundedBox(bgHex, bgHex, 8)
            minHeight = dp(42)
            setPadding(dp(10), dp(6), dp(10), dp(6))
        }
    }

    private fun makeSignedNumberInput(initial: String): EditText {
        return EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_FLAG_SIGNED
            setText(initial)
            textSize = 15f
            setPadding(dp(10), dp(8), dp(10), dp(8))
            background = roundedBox("#F8FAFC", "#94A3B8", 6)
        }
    }

    private fun makeSpeedRow(label: String, input: EditText): LinearLayout {
        val wrapper = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply { bottomMargin = dp(6) }
        }
        wrapper.addView(makeLabel(label))

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val negBtn = makeActionButton("-15万", "#E2E8F0", Color.parseColor("#0F172A")).apply {
            setOnClickListener { input.setText((-S5Protocol.DEFAULT_SLEW_SPEED).toString()) }
        }
        val zeroBtn = makeActionButton("0", "#E2E8F0", Color.parseColor("#0F172A")).apply {
            setOnClickListener { input.setText("0") }
        }
        val posBtn = makeActionButton("+15万", "#E2E8F0", Color.parseColor("#0F172A")).apply {
            setOnClickListener { input.setText(S5Protocol.DEFAULT_SLEW_SPEED.toString()) }
        }

        row.addView(input, weightParams(1.6f, marginEnd = dp(6)))
        row.addView(negBtn, weightParams(0.75f, marginEnd = dp(4)))
        row.addView(zeroBtn, weightParams(0.55f, marginEnd = dp(4)))
        row.addView(posBtn, weightParams(0.75f))
        wrapper.addView(row)
        return wrapper
    }

    private fun makeDistCell(caption: String): Pair<LinearLayout, TextView> {
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(8), dp(6), dp(8), dp(6))
            background = roundedBox("#F8FAFC", "#CBD5E1", 6)
        }
        val cap = TextView(this).apply {
            text = caption
            textSize = 11f
            setTextColor(Color.parseColor("#475569"))
        }
        val value = TextView(this).apply {
            text = "---"
            textSize = 14f
            typeface = Typeface.MONOSPACE
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(Color.parseColor("#0F172A"))
        }
        box.addView(cap)
        box.addView(value)
        return Pair(box, value)
    }

    private fun weightParams(weight: Float, marginEnd: Int = 0): LinearLayout.LayoutParams {
        return LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            weight
        ).apply {
            this.marginEnd = marginEnd
        }
    }

    private fun roundedBox(bgHex: String, strokeHex: String, radiusDp: Int): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(Color.parseColor(bgHex))
            setStroke(dp(1), Color.parseColor(strokeHex))
        }
    }

    private fun dp(value: Int): Int {
        return (value * resources.displayMetrics.density).toInt()
    }
}
