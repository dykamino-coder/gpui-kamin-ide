//! Create missing Windows shortcuts and remove only plain links to this installation.
//! The program was called KaminIDE: its plain link takes the new name, a link the
//! person changed keeps the old one.

use crate::retired::APP;
use std::path::Path;

const FOLDERS: &str =
    "@([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))";

pub(crate) fn creation_command(install_dir: &Path) -> std::process::Command {
    helper(
        install_dir,
        &creation_script_for_folders(install_dir, FOLDERS),
    )
}

pub(crate) fn removal_command(install_dir: &Path) -> std::process::Command {
    helper(install_dir, &removal_script_for_folders(FOLDERS))
}

fn helper(install_dir: &Path, script: &str) -> std::process::Command {
    let mut cmd = crate::steps::quiet_cmd(
        "powershell",
        &["-NoProfile", "-NonInteractive", "-Command", script],
    );
    cmd.env("KAMIN_LINK_TARGET", install_dir.join(APP));
    cmd
}

/// Whether `$link` is a plain link to this installation (`$w` is WScript.Shell).
const PLAIN: &str = r#"
        function Test-Plain($link) {
            try {
                $item = Get-Item -LiteralPath $link -Force
                if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {return $false}
                $s = $w.CreateShortcut($link)
                return [string]::Equals($s.TargetPath, $env:KAMIN_LINK_TARGET, [StringComparison]::OrdinalIgnoreCase) -and
                    $s.Arguments -is [string] -and $s.Arguments.Length -eq 0
            } catch {return $false}
        }
"#;

fn removal_script_for_folders(folders: &str) -> String {
    format!(
        r#"
        $ErrorActionPreference = 'Stop'
        $w = New-Object -ComObject WScript.Shell
        {PLAIN}
        foreach ($p in {folders}) {{
            if (!$p) {{continue}}
            foreach ($name in 'KaminADE.lnk', 'KaminIDE.lnk') {{
                $link = Join-Path $p $name
                try {{if (Test-Plain $link) {{Remove-Item -LiteralPath $link}}}} catch {{continue}}
            }}
        }}
    "#
    )
}

fn creation_script_for_folders(install_dir: &Path, folders: &str) -> String {
    let target = powershell_literal(&install_dir.join(APP).display().to_string());
    let working_directory = powershell_literal(&install_dir.display().to_string());

    format!(
        r#"
        $ErrorActionPreference = 'Stop'
        $w = New-Object -ComObject WScript.Shell
        {PLAIN}
        foreach ($p in {folders}) {{
           if (!$p) {{continue}}
           $link = Join-Path $p 'KaminADE.lnk'
           $old = Join-Path $p 'KaminIDE.lnk'
           # An unavailable target may be on a disconnected drive.
           if (Test-Path -LiteralPath $link) {{continue}}
           if (Test-Path -LiteralPath $old) {{
               if (Test-Plain $old) {{Move-Item -LiteralPath $old -Destination $link}}
               continue
           }}
           $s = $w.CreateShortcut($link)
           $s.TargetPath = {target}
           $s.WorkingDirectory = {working_directory}
           $s.Save()
        }}
    "#
    )
}

fn powershell_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(test)]
#[path = "shortcuts_tests.rs"]
mod tests;
