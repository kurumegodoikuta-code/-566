# Trimble S5 SPP Tester (Android Kotlin / Gradle Kotlin DSL)

`S5_protocol_spec.md` に基づいて作成した、外部ライブラリなしの Android ネイティブ Kotlin アプリプロジェクトです。

## 構成
- `app/src/main/java/com/s5spp/tester/protocol/S5Protocol.kt` — コマンドフレーム組み立て、受信ストリーム切り出し（`0xC0` 区切り / `02 45 00 02 01 64` 固定64B）、ACK解析、角度飛びフィルタ（40,000,000以上破棄）、距離妥当性検証
- `app/src/main/java/com/s5spp/tester/bluetooth/S5BluetoothClient.kt` — Bluetooth Classic SPP (`00001101-0000-1000-8000-00805F9B34FB`) 接続、第4章ハンドシェイク・初期化（各ACK `80 00` 待機）、2.5秒周期 `FF C0` キープアライブ、旋回自動停止タイマー・安全停止 `5B`
- `app/src/main/java/com/s5spp/tester/MainActivity.kt` — ペアリング済み機器選択、接続/切断、角度・距離（生値 / ÷1000 / ÷10000）表示、旋回・測距の安全確認ダイアログ、緊急停止（`5B`×3）、HEX/ASCII送受信ログ表示・共有

## ビルド要件
- Android Studio または Gradle 8.9 + JDK 17 + Android SDK Platform 35
- `minSdk = 26` / `targetSdk = 35`
- 外部サードパーティライブラリ不使用
