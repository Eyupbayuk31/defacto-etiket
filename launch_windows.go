//go:build windows

package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
)

func hideWindow(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: 0x08000000, // CREATE_NO_WINDOW
	}
}

func findChromiumBrowser() string {
	programFiles := os.Getenv("ProgramFiles")
	programFilesX86 := os.Getenv("ProgramFiles(x86)")
	localAppData := os.Getenv("LOCALAPPDATA")

	candidates := []string{
		filepath.Join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
		filepath.Join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
		filepath.Join(programFiles, "BraveSoftware", "Brave-Browser", "Application", "brave.exe"),
	}

	for _, p := range candidates {
		if p != "" {
			if st, err := os.Stat(p); err == nil && !st.IsDir() {
				return p
			}
		}
	}
	return ""
}

func openAppWindow(url string) {
	browser := findChromiumBrowser()
	if browser != "" {
		profileDir := filepath.Join(os.TempDir(), "DeFactoEtiketProfile")
		if localApp := os.Getenv("LOCALAPPDATA"); localApp != "" {
			profileDir = filepath.Join(localApp, "DeFactoEtiket", "Profile")
		}
		_ = os.MkdirAll(profileDir, 0o755)

		cmd := exec.Command(browser,
			"--app="+url,
			"--user-data-dir="+profileDir,
			"--window-size=1220,840",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-features=TranslateUI",
		)
		hideWindow(cmd)
		if err := cmd.Start(); err == nil {
			return
		}
	}
	// Fallback if no Edge/Chrome is installed
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	hideWindow(cmd)
	_ = cmd.Start()
}

func openFileWithDefaultApp(path string) error {
	cmd := exec.Command("cmd", "/c", "start", "", path)
	hideWindow(cmd)
	return cmd.Start()
}
