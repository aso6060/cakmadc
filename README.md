# ÇakmaDC

Hafif, düşük RAM tüketimli, **Rust + Tauri (WebView2)** masaüstü ve **Node.js + WebSocket + SQLite** sunuculu sesli/yazılı sohbet uygulaması.

## Özellikler
- **Sesli Sohbet (WebRTC P2P + Web Audio API):** Gürültü azaltma, yankı/AGC, ses eşiği (noise gate), kompresör, mikrofon testi, kişi bazlı sağ tık ses ayarı.
- **1080p 60 FPS Ekran Paylaşımı:** İsteğe bağlı izleme (Discord tarzı).
- **Senkronize Müzik & Radyo Botu:** `/çal`, `/play`, `/ara`, `/radyo`, `/geç`, `/duraklat`, `/devam`, `/sıra`, `/dur`, `/ses` — YouTube, YouTube Music ve Spotify parça/playlist desteği.
- **Sürükle-Bırak Dosya Paylaşımı:** 25 MB'a kadar tüm dosya türleri.
- **Tek Seferlik Giriş (Windows DPAPI) & Kalıcı Yedek:** Şifreli oturum kaydı, `cakmadc://` davet protokolü, `%LOCALAPPDATA%` PC yedekli otomatik sunucu kurtarma.
- **Windows Setup Kurulumu (NSIS):** Kendi klasörüne kurulum, masaüstü kısayolu, Başlat Menüsü / Windows Arama kaydı ve otomatik güncelleme.
- **Klavye & Mouse Kısayolları:** Oyun içinde bile çalışan klavye ve mouse tuşu (Mouse 4, Mouse 5, Orta/Sağ tuş) kısayolları ve Bas-Konuş.



## Yerel Geliştirme
```bash
npm install
npm start
```
Windows Setup kurulum dosyasını (`CakmaDC-Setup.exe`) derlemek için (Rust kuruluysa):
```bash
npm run build:setup
```
