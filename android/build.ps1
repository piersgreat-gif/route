# Builds website\route.apk from the app's own files, using only the Android SDK already installed.
# Raise $code by one for every version you give people, or phones will refuse the update.
$ErrorActionPreference = 'Stop'
$code = 12; $name = '0.5.2'
# Where the website folder is online, such as https://example.com/ (ends in a slash). Updates stay off while this is empty,
# and phones only learn the address from an installed app, so set it before giving the app to people.
$site = 'https://route.getroute.workers.dev/'
$here = $PSScriptRoot; $root = Split-Path $here; $sdk = $env:ANDROID_HOME; $java = "$env:JAVA_HOME\bin"
$tools = (Get-ChildItem "$sdk\build-tools" | Sort-Object { [version]$_.Name } | Select-Object -Last 1).FullName
$jar = (Get-ChildItem "$sdk\platforms\*\android.jar" | Select-Object -Last 1).FullName
$out = "$here\build"; $keys = "$here\keys"
function Invoke-Tool { $exe, $rest = $args; & $exe @rest; if ($LASTEXITCODE) { throw "$(Split-Path $exe -Leaf) failed" } }

if (Test-Path $out) { Remove-Item $out -Recurse -Force }
$www = "$out\assets\www"; New-Item -ItemType Directory -Force $www, "$out\classes", "$out\dex", $keys, "$root\website" | Out-Null
foreach ($f in 'index.html', 'manifest.webmanifest', 'css', 'js', 'vendor', 'icons') { Copy-Item "$root\$f" $www -Recurse }

if ($site -and $site -notmatch '^https://[^\s''"<>&\\]+/$') { throw 'The site must start with https:// and end with a slash' }
$pub = Invoke-Tool node "$here\update.mjs" key
Copy-Item "$here\res" "$out\res" -Recurse
[IO.File]::WriteAllText("$out\res\values\updates.xml", "<resources><string name=`"site`">$site</string><string name=`"updates_key`">$pub</string></resources>")
Invoke-Tool "$tools\aapt2.exe" compile --dir "$out\res" -o "$out\res.zip"
Invoke-Tool "$tools\aapt2.exe" link -o "$out\raw.apk" -I $jar --manifest "$here\AndroidManifest.xml" --min-sdk-version 26 --target-sdk-version 36 --version-code $code --version-name $name "$out\res.zip"
Invoke-Tool "$java\javac.exe" -nowarn "-Xlint:-options" "-Xlint:-deprecation" "-XDstringConcat=inline" -source 17 -target 17 -cp $jar -d "$out\classes" (Get-ChildItem "$here\src" -Recurse -Filter *.java).FullName
$classes = (Get-ChildItem "$out\classes" -Recurse -Filter *.class).FullName
Invoke-Tool "$java\java.exe" -cp "$tools\lib\d8.jar" com.android.tools.r8.D8 --release --min-api 26 --lib $jar --output "$out\dex" @classes
Push-Location "$out\dex"; try { Invoke-Tool "$tools\aapt.exe" add "$out\raw.apk" classes.dex | Out-Null } finally { Pop-Location }
# Added by hand because aapt2 on Windows stores backslashes, which Android cannot open.
$assets = Get-ChildItem "$out\assets" -Recurse -File | ForEach-Object { $_.FullName.Substring($out.Length + 1).Replace('\', '/') }
Push-Location $out; try { Invoke-Tool "$tools\aapt.exe" add "$out\raw.apk" @assets | Out-Null } finally { Pop-Location }
Invoke-Tool "$tools\zipalign.exe" -f -P 16 4 "$out\raw.apk" "$out\aligned.apk"

# The signing key proves updates come from you. Lose it and nobody can update; share it and anyone can fake one.
if (-not (Test-Path "$keys\route.jks")) {
    $bytes = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [IO.File]::WriteAllText("$keys\password.txt", ([BitConverter]::ToString($bytes) -replace '-', ''))
    Invoke-Tool "$java\keytool.exe" -genkeypair -keystore "$keys\route.jks" -alias route -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Route" "-storepass:file" "$keys\password.txt" "-keypass:file" "$keys\password.txt"
}
Invoke-Tool "$java\java.exe" -jar "$tools\lib\apksigner.jar" sign --ks "$keys\route.jks" --ks-key-alias route --ks-pass "file:$keys\password.txt" --out "$root\website\route.apk" "$out\aligned.apk"
Remove-Item "$root\website\route.apk.idsig" -ErrorAction SilentlyContinue
"Built website\route.apk, version $name ($code), {0:N2} MB" -f ((Get-Item "$root\website\route.apk").Length / 1MB)
