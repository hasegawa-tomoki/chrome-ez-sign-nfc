# ez-sign

NFC 電子ペーパータグに画像を書き込む Web アプリケーション。

Sony RC-S380 (PaSoRi) を WebUSB API で制御し、4色 (黒・白・黄・赤) の電子ペーパーに PNG 画像を転送します。Chrome 専用、bundler 不要の純粋な ES Modules 構成です。

## 対応デバイス

- **NFC リーダー**: Sony RC-S380/S (PaSoRi) — USB 接続
- **電子ペーパー**: 4.2 インチ 4 色 400x300 (ISO 14443-A / ISO-DEP 対応)

## 使い方

```bash
php -S localhost:8000
# Chrome で http://localhost:8000/src/ を開く
```

1. RC-S380 を USB 接続し、電子ペーパータグをリーダーに置く
2. 「接続」ボタンでデバイスに接続
3. 4 色 PNG 画像 (400x300) を選択
4. 「書き込み」で画像を転送・表示

## ファイル構成

```
src/
  index.html                UI
  vendor/nfc/
    app.js                  アプリケーションロジック
    rcs380.js               RC-S380 Port-100 プロトコルドライバ (WebUSB)
    nfc14443a.js            ISO 14443-A アクティベーション / ISO-DEP トランスポート
    epaper.js               電子ペーパー APDU コマンド
    image.js                画像処理パイプライン (4色変換 → パック → 圧縮 → フラグメント)
    lzo1x.js                LZO1X-1 圧縮
docs/
  EPaperNFCProtocol.md      電子ペーパー NFC プロトコル仕様
  EPaperNFCProtocol-ja.md   同 日本語版
```

## Acknowledgments

本プロジェクトの実装にあたり、以下の公開情報・オープンソースプロジェクトを参考にしました。

### Port-100 プロトコル (RC-S380)

- [aruneko/WebUSB-RC-S380](https://github.com/aruneko/WebUSB-RC-S380) (MIT) — TypeScript WebUSB ドライバ。Port-100 コマンド体系・フレームフォーマット・InSetProtocol パラメータの確認に使用
- [aruneko/WebUSB-MyNumberCard](https://github.com/aruneko/WebUSB-MyNumberCard) (MIT) — ISO 14443 Type B の InSetRF パラメータの確認に使用
- [saturday06/webusb-felica](https://github.com/saturday06/webusb-felica) — WebUSB FeliCa デモ。Port-100 フレームの実例

### NFC 電子ペーパープロトコル

- [alt-core/nfc-eink](https://github.com/alt-core/nfc-eink) (MIT) — Python 実装。APDU コマンド体系・画像パック方式の参考
- [niw/EPaperNFCSwift](https://github.com/niw/EPaperNFCSwift) (MIT) — Swift 実装。プロトコル仕様の検証

### ISO 規格・公開仕様

- ISO/IEC 14443-3 — REQA、アンチコリジョン、SELECT コマンド
- ISO/IEC 14443-4 — RATS、ATS、ISO-DEP I-Block/R-Block/S-Block エンコーディング
- NXP AN10834 — MIFARE ISO/IEC 14443 PICC Selection (アプリケーションノート)
- [Linux kernel LZO format documentation](https://github.com/torvalds/linux/blob/master/Documentation/staging/lzo.rst) — LZO バイトストリームフォーマット仕様。`lzo1x.js` のクリーンルーム実装はこの公開仕様のみに基づいています

## License

MIT License. See [LICENSE](LICENSE) file.
