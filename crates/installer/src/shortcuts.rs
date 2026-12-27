//! PowerShell script used to create and repair Windows shortcuts.

use std::path::Path;

pub(crate) fn creation_script(install_dir: &Path) -> String {
    creation_script_for_folders(
        install_dir,
        "@([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))",
    )
}

fn creation_script_for_folders(install_dir: &Path, folders: &str) -> String {
    let target = powershell_literal(&install_dir.join("kaminide-gpui.exe").display().to_string());
    let working_directory = powershell_literal(&install_dir.display().to_string());

    format!(
        r#"
        $ErrorActionPreference = 'Stop'
        $w = New-Object -ComObject WScript.Shell
        foreach ($p in {folders}) {{
           if (!$p) {{continue}}
           $link = Join-Path $p 'KaminIDE.lnk'
           $present = Test-Path -LiteralPath $link
           if ($present -and ((Get-Item -LiteralPath $link).Attributes -band [IO.FileAttributes]::ReparsePoint)) {{continue}}
           $s = $w.CreateShortcut($link)
           if (!$present -or $s.TargetPath -ne {target}) {{
               if ($present) {{
                   if (!$s.TargetPath -or [IO.Path]::GetExtension($s.TargetPath) -ne '.exe' -or (Test-Path -LiteralPath $s.TargetPath)) {{continue}}
                   $s.Arguments = ''
               }}
               $s.TargetPath = {target}; $s.WorkingDirectory = {working_directory}; $s.Save()
           }}
        }}
    "#
    )
}

fn powershell_literal(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_both_shortcuts_with_the_install_directory() {
        let install_dir = Path::new(r"C:\Users\Test\KaminIDE-GPUI");
        let script = creation_script(install_dir);
        let expected_target = install_dir.join("kaminide-gpui.exe");

        assert!(script.contains("[Environment]::GetFolderPath('Programs')"));
        assert!(script.contains("[Environment]::GetFolderPath('Desktop')"));
        assert!(script.contains(&format!("$s.TargetPath = '{}'", expected_target.display())));
        assert!(script.contains("$s.WorkingDirectory = 'C:\\Users\\Test\\KaminIDE-GPUI'"));
    }

    #[test]
    fn escapes_single_quotes_in_install_paths() {
        let script = creation_script(Path::new(r"C:\Users\O'Brien\KaminIDE-GPUI"));

        assert!(script.contains(r"C:\Users\O''Brien\KaminIDE-GPUI"));
        assert!(script.contains("kaminide-gpui.exe'"));
        assert!(!script.contains(r"C:\Users\O'Brien"));
    }

    #[cfg(windows)]
    #[test]
    fn writes_working_directory_to_a_real_windows_shortcut() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let install_dir = root.join("install");
        let shortcut_dir = root.join("shortcuts");
        std::fs::create_dir_all(&install_dir).expect("create install directory");
        std::fs::create_dir_all(&shortcut_dir).expect("create shortcut directory");
        std::fs::write(install_dir.join("kaminide-gpui.exe"), []).expect("create target");

        let folders = format!(
            "@({})",
            powershell_literal(&shortcut_dir.display().to_string())
        );
        let script = creation_script_for_folders(&install_dir, &folders);
        let other = root.join("other");
        std::fs::create_dir(&other).unwrap();
        let foreign = other.join("kaminide-gpui.exe");
        std::fs::write(&foreign, []).unwrap();
        let create_other = creation_script_for_folders(&other, &folders);
        // Use one private PowerShell process for the entire fixture. Its budget
        // includes startup and five operations. Production still gets 30 s.
        let report = root.join("shortcut.txt");
        let check = format!(
            r#"
            $ErrorActionPreference='Stop'
            $file={link}
            {create_other}
            $before=[Convert]::ToBase64String([IO.File]::ReadAllBytes($file))
            {script}
            if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($file)) -cne $before) {{throw 'foreign shortcut changed'}}
            [IO.File]::Delete({other})
            {script}
            {script}
            $s=(New-Object -ComObject WScript.Shell).CreateShortcut($file)
            [IO.File]::WriteAllLines({report}, [string[]]@($s.TargetPath, $s.WorkingDirectory),
                [Text.UTF8Encoding]::new($false))
        "#,
            link = powershell_literal(&shortcut_dir.join("KaminIDE.lnk").display().to_string()),
            other = powershell_literal(&foreign.display().to_string()),
            report = powershell_literal(&report.display().to_string())
        );
        let mut cmd = crate::steps::quiet_cmd(
            "powershell",
            &["-NoProfile", "-NonInteractive", "-Command", &check],
        );
        assert!(
            crate::bounded::run(&mut cmd, std::time::Duration::from_secs(120))
                .unwrap()
                .success()
        );
        // WScript may expand an 8.3 TEMP prefix. Compare the actual objects.
        let found = std::fs::read_to_string(report).unwrap();
        let mut paths = found.lines().map(|p| Path::new(p).canonicalize().unwrap());
        for expected in [install_dir.join("kaminide-gpui.exe"), install_dir] {
            assert_eq!(paths.next().unwrap(), expected.canonicalize().unwrap());
        }
    }
}
