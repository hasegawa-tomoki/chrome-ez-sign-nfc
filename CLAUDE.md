# 技術

* HTML
* JavaScript

# 仕様

* <img>タグに4色のpng画像が読み込まれた状態
* USB接続されたNFCリーダーを使って電子ペーパーに書き込む

# 4色パレット (RGB)

| インデックス | 色 | RGB |
|---|---|---|
| 0x00 | Black | (0, 0, 0) |
| 0x01 | White | (255, 255, 255) |
| 0x02 | Yellow | (255, 255, 0) |
| 0x03 | Red | (255, 0, 0) |

# 対象デバイス

* 電子ペーパー: 4.2インチ 4色 (400x300), 方向=Normal
* NFCリーダー: Sony RC-S380 (PaSoRi), WebUSB API経由

# ディレクトリ

/docs ... NFC電子ペーパーの仕様
/src ... HTML + vendor/nfc/ 以下に JavaScript ソースコード

# RC-S380 WebUSB プロトコル (実機検証済み)

## InSetRF (106A Type A)
* パラメータ: `02 03 0F 03`

## InSetProtocol
* フォーマット: タグ-値ペア `[tag, value, tag, value, ...]`
* SENS_REQ: `01 00 02 00 05 01 00 06 07 07`
  * add_parity(04)は変更しない（ハードウェアが処理）
  * last_byte_bit_count=7 で7bit短フレーム（REQA）対応
* SDD: `04 01 07 08`
* SELECT/RATS: `01 01 02 01`

## InCommRF
* フォーマット: `[timeout_lo][timeout_hi][data]` (brtyフィールドなし)
* タイムアウト計算: `min((ms + 1) * 10, 0xFFFF)`
* レスポンス: `[status 4B LE][skip 1B][tag_data...]` (タグデータはオフセット5から)

