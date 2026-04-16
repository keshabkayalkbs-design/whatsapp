Write-Host "Waiting for npm install to finish..."
while (!(Test-Path "node_modules")) {
    Start-Sleep -Seconds 2
}
Write-Host "Dependencies found. Starting server..."
npm start
