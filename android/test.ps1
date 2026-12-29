# Tests the over-the-air update code on this computer, with a throwaway key and a throwaway update. No phone needed.
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot; $java = "$env:JAVA_HOME\bin"
$t = Join-Path ([IO.Path]::GetTempPath()) ("route-test-" + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory "$t\classes", "$t\made" | Out-Null
try {
    $env:ROUTE_KEYS = "$t\keys"; $env:ROUTE_OUT = "$t\made"
    [IO.File]::WriteAllText("$t\key.txt", (node "$here\update.mjs" key)); node "$here\update.mjs" 3 2
    & "$java\javac.exe" -nowarn -d "$t\classes" "$here\src\nav\route\app\Updates.java" "$here\src\nav\route\app\Flights.java" "$here\test\nav\route\app\UpdatesTest.java" "$here\test\nav\route\app\FlightsTest.java"
    if ($LASTEXITCODE) { throw 'Did not compile' }
    & "$java\java.exe" -cp "$t\classes" nav.route.app.UpdatesTest $t "$t\key.txt" "$t\made" (Split-Path $here); $code = $LASTEXITCODE
    & "$java\java.exe" -cp "$t\classes" nav.route.app.FlightsTest; if ($LASTEXITCODE) { $code = $LASTEXITCODE }
} finally { Remove-Item Env:ROUTE_KEYS, Env:ROUTE_OUT; Remove-Item $t -Recurse -Force }
exit $code
