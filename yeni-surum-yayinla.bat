@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion

echo ============================================
echo   CakmaDC - Yeni Surum Yayinlama Araci
echo ============================================
echo.

set /p VER="Yeni surum numarasi (ornek: 1.0.1): "
if "%VER%"=="" (
  echo Surum numarasi bos olamaz!
  pause
  exit /b 1
)

set /p NOTE="Neler degisti (kisa aciklama): "
if "%NOTE%"=="" set NOTE=Yeni guncelleme v%VER%

echo.
echo [1/4] Surum numaralari v%VER% olarak guncelleniyor...
powershell -NoProfile -Command ^
  "$v = '%VER%';" ^
  "(Get-Content 'package.json' -Raw) -replace '\"version\":\s*\"[^\"]+\"', ('\"version\": \"' + $v + '\"') | Set-Content 'package.json' -NoNewline;" ^
  "(Get-Content 'src-tauri/tauri.conf.json' -Raw) -replace '\"version\":\s*\"[^\"]+\"', ('\"version\": \"' + $v + '\"') | Set-Content 'src-tauri/tauri.conf.json' -NoNewline;" ^
  "(Get-Content 'src-tauri/Cargo.toml' -Raw) -replace '(?m)^version\s*=\s*\"[^\"]+\"', ('version = \"' + $v + '\"') | Set-Content 'src-tauri/Cargo.toml' -NoNewline"

echo [2/4] Degisiklikler Git'e kaydediliyor...
git add -A
git commit -m "release: v%VER% - %NOTE%"

echo [3/4] v%VER% etiketi olusturuluyor...
git tag -a "v%VER%" -m "%NOTE%"

echo [4/4] GitHub'a gonderiliyor...
git push origin main
git push origin "v%VER%"

echo.
echo ============================================
echo   TAMAMLANDI!
echo   - Render sunucusu otomatik guncelleniyor.
echo   - GitHub Actions 3-5 dk icinde CakmaDC-Setup.exe ve
echo     CakmaDC.exe dosyalarini derleyip Release olarak yayinlayacak.
echo   - Ardindan tum PC'lerde otomatik guncelleme
echo     bildirimi cikacak!
echo ============================================
pause
