# ÇakmaDC

Hafif, düşük RAM tüketimli, **Rust + Tauri (WebView2)** masaüstü ve **Node.js + WebSocket + SQLite** sunuculu sesli/yazılı sohbet uygulaması.

## Özellikler
- **Sesli Sohbet (WebRTC P2P + Web Audio API):** Gürültü azaltma, yankı/AGC, ses eşiği (noise gate), kompresör, mikrofon testi, kişi bazlı sağ tık ses ayarı.
- **1080p 60 FPS Ekran Paylaşımı:** İsteğe bağlı izleme (Discord tarzı).
- **Senkronize Müzik & Radyo Botu:** `/çal`, `/play`, `/ara`, `/radyo`, `/geç`, `/duraklat`, `/devam`, `/sıra`, `/dur`, `/ses` ve YouTube oynatma listesi desteği.
- **Sürükle-Bırak Dosya Paylaşımı:** 25 MB'a kadar tüm dosya türleri.
- **Tek Seferlik Giriş (Windows DPAPI):** Şifreli oturum kaydı, `cakmadc://` davet protokolü, PC yedekli otomatik kurtarma.
- **Otomatik Güncelleme:** GitHub Releases üzerinden yeni sürüm çıktığında tüm PC'ler tek tıkla kendini günceller.

## Yeni Sürüm Yayınlama (Otomatik Güncelleme)
Repo'ya erişimi olan herkes yeni sürüm çıkarabilir:

1. Değişikliklerini yap.
2. Klasördeki **`yeni-surum-yayinla.bat`** dosyasına çift tıkla.
3. Yeni sürüm numarasını (örnek: `1.0.1`) ve kısa notunu yaz.
4. Betik otomatik olarak sürümü günceller, `main` dalını ve `v1.0.1` etiketini GitHub'a gönderir:
   - **Render** sunucuyu otomatik günceller.
   - **GitHub Actions** 3–5 dk içinde Windows için `CakmaDC.exe` dosyasını derleyip **GitHub Release** olarak yayınlar.
   - Uygulamayı açan herkesin ekranında **"Yeni sürüm hazır"** bildirimi çıkar ve tek tıkla güncellenir.

## Yerel Geliştirme
```bash
npm install
npm start
```
Masaüstü `.exe` derlemek için (Rust kuruluysa):
```bash
cargo build --release --manifest-path src-tauri/Cargo.toml
```
