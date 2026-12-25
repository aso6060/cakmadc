!macro NSIS_HOOK_POSTINSTALL
  ; Masaüstü kısayolu oluştur
  CreateShortCut "$DESKTOP\ÇakmaDC.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0 SW_SHOWNORMAL "" "ÇakmaDC - Sesli ve Yazılı Sohbet"

  ; Windows Arama ve Başlat Menüsü kısayolu oluştur ("çakmadc" / "cakmadc" aramalarında anında çıkar)
  CreateShortCut "$SMPROGRAMS\ÇakmaDC.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe" 0 SW_SHOWNORMAL "" "ÇakmaDC - Sesli ve Yazılı Sohbet"

  ; Windows App Paths ve davet protokolü kayıtları
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${MAINBINARYNAME}.exe" "Path" "$INSTDIR"

  WriteRegStr HKCU "Software\Classes\cakmadc" "" "URL:ÇakmaDC Davet Protokolü"
  WriteRegStr HKCU "Software\Classes\cakmadc" "URL Protocol" ""
  WriteRegStr HKCU "Software\Classes\cakmadc\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\ÇakmaDC.lnk"
  Delete "$SMPROGRAMS\ÇakmaDC.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\App Paths\${MAINBINARYNAME}.exe"
!macroend
