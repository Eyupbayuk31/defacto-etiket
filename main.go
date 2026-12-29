package main

import (
	"archive/zip"
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"
)

//go:embed all:web
var embeddedWeb embed.FS

var (
	closeMu    sync.Mutex
	closeTimer *time.Timer
	safeNameRe = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

	pdfCacheMu    sync.RWMutex
	cachedPdfData []byte
	cachedPdfName = "DeFacto_Etiket.pdf"
)

func main() {
	portFlag := flag.Int("port", 0, "TCP port to bind on 127.0.0.1 (0 for automatic)")
	noOpenFlag := flag.Bool("no-open", false, "Do not open browser window automatically")
	noAutoExitFlag := flag.Bool("no-auto-exit", false, "Disable auto-exit when window closes")
	flag.Parse()

	_ = mime.AddExtensionType(".mjs", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".js", "text/javascript; charset=utf-8")
	_ = mime.AddExtensionType(".css", "text/css; charset=utf-8")
	_ = mime.AddExtensionType(".svg", "image/svg+xml")

	subFS, err := fs.Sub(embeddedWeb, "web")
	if err != nil {
		panic(err)
	}

	addr := fmt.Sprintf("127.0.0.1:%d", *portFlag)
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		panic(err)
	}
	actualPort := ln.Addr().(*net.TCPAddr).Port
	url := fmt.Sprintf("http://127.0.0.1:%d/", actualPort)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	mux := http.NewServeMux()

	mux.HandleFunc("/api/info", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"desktop":  true,
			"platform": runtime.GOOS,
			"author":   "Eyüp Bayuk",
		})
	})

	mux.HandleFunc("/api/ping", func(w http.ResponseWriter, r *http.Request) {
		closeMu.Lock()
		if closeTimer != nil {
			closeTimer.Stop()
			closeTimer = nil
		}
		closeMu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("/api/close", func(w http.ResponseWriter, r *http.Request) {
		if !*noAutoExitFlag {
			closeMu.Lock()
			if closeTimer != nil {
				closeTimer.Stop()
			}
			closeTimer = time.AfterFunc(3*time.Second, func() {
				cancel()
			})
			closeMu.Unlock()
		}
		w.WriteHeader(http.StatusNoContent)
	})

	// Extract PriceSticker PDF (or first PDF) directly from a DeFacto portal ZIP archive
	mux.HandleFunc("/api/extract-zip", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, 100<<20))
		if err != nil {
			http.Error(w, "ZIP okunamadı", http.StatusBadRequest)
			return
		}
		zr, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
		if err != nil {
			http.Error(w, "Geçersiz ZIP dosyası", http.StatusBadRequest)
			return
		}

		var chosen *zip.File
		for _, f := range zr.File {
			if f.FileInfo().IsDir() {
				continue
			}
			lower := strings.ToLower(filepath.Base(f.Name))
			if !strings.HasSuffix(lower, ".pdf") {
				continue
			}
			if strings.Contains(lower, "pricesticker") || strings.Contains(lower, "fiyat") {
				chosen = f
				break
			}
			if chosen == nil {
				chosen = f
			}
		}

		if chosen == nil {
			http.Error(w, "ZIP içinde etiket PDF dosyası bulunamadı", http.StatusNotFound)
			return
		}

		rc, err := chosen.Open()
		if err != nil {
			http.Error(w, "ZIP içindeki PDF açılamadı", http.StatusInternalServerError)
			return
		}
		defer rc.Close()

		pdfBytes, err := io.ReadAll(io.LimitReader(rc, 100<<20))
		if err != nil {
			http.Error(w, "PDF okuma hatası", http.StatusInternalServerError)
			return
		}

		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("X-PDF-Filename", filepath.Base(chosen.Name))
		_, _ = w.Write(pdfBytes)
	})

	// Save generated PDF to temp folder and open in Windows default PDF viewer
	mux.HandleFunc("/api/open-pdf", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rawName := r.URL.Query().Get("name")
		if rawName == "" {
			rawName = "DeFacto_Etiket.pdf"
		}
		cleanName := safeNameRe.ReplaceAllString(filepath.Base(rawName), "_")
		if !strings.HasSuffix(strings.ToLower(cleanName), ".pdf") {
			cleanName += ".pdf"
		}

		outDir := filepath.Join(os.TempDir(), "DeFactoEtiket")
		if err := os.MkdirAll(outDir, 0o755); err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		stamp := time.Now().Format("150405")
		outPath := filepath.Join(outDir, stamp+"_"+cleanName)

		f, err := os.Create(outPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		_, copyErr := io.Copy(f, io.LimitReader(r.Body, 150<<20))
		closeErr := f.Close()
		if copyErr != nil || closeErr != nil {
			http.Error(w, "PDF yazma hatası", http.StatusInternalServerError)
			return
		}

		if err := openFileWithDefaultApp(outPath); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusOK)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":    false,
				"path":  outPath,
				"error": err.Error(),
			})
			return
		}

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":   true,
			"path": outPath,
		})
	})

	// Cache generated PDF in RAM so the desktop app window can print it via same-origin HTTP
	mux.HandleFunc("/api/cache-pdf", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		data, err := io.ReadAll(io.LimitReader(r.Body, 150<<20))
		if err != nil || len(data) == 0 {
			http.Error(w, "PDF verisi okunamadı", http.StatusBadRequest)
			return
		}
		rawName := r.URL.Query().Get("name")
		if rawName == "" {
			rawName = "DeFacto_Etiket.pdf"
		}
		cleanName := safeNameRe.ReplaceAllString(filepath.Base(rawName), "_")
		if !strings.HasSuffix(strings.ToLower(cleanName), ".pdf") {
			cleanName += ".pdf"
		}
		pdfCacheMu.Lock()
		cachedPdfData = data
		cachedPdfName = cleanName
		pdfCacheMu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("/api/current.pdf", func(w http.ResponseWriter, r *http.Request) {
		pdfCacheMu.RLock()
		data := cachedPdfData
		name := cachedPdfName
		pdfCacheMu.RUnlock()
		if len(data) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`inline; filename="%s"`, name))
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(data)
	})

	mux.HandleFunc("/api/printers", func(w http.ResponseWriter, r *http.Request) {
		printers, err := listPrinters()
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": err.Error(), "printers": []PrinterEntry{}})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"printers": printers})
	})

	mux.HandleFunc("/api/printer-caps", func(w http.ResponseWriter, r *http.Request) {
		name := r.URL.Query().Get("name")
		w.Header().Set("Content-Type", "application/json")
		if name == "" {
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "yazıcı adı gerekli"})
			return
		}
		caps, err := getPrinterCaps(name)
		if err != nil {
			w.WriteHeader(http.StatusOK)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": err.Error()})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "caps": caps})
	})

	mux.HandleFunc("/api/print-direct", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req DirectPrintRequest
		if err := json.NewDecoder(io.LimitReader(r.Body, 100<<20)).Decode(&req); err != nil {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadRequest)
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": false, "error": "geçersiz yazdırma isteği"})
			return
		}
		totalPrinted, spoolPages, err := executeDirectPrint(req)
		w.Header().Set("Content-Type", "application/json")
		if err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"ok":           false,
				"error":        err.Error(),
				"totalPrinted": totalPrinted,
			})
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":           true,
			"totalPrinted": totalPrinted,
			"spoolPages":   spoolPages,
		})
	})

	fileServer := http.FileServer(http.FS(subFS))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		cleanPath := strings.TrimPrefix(r.URL.Path, "/")
		if cleanPath != "" && (strings.HasSuffix(cleanPath, ".js") || strings.HasSuffix(cleanPath, ".mjs")) {
			if gzBytes, err := fs.ReadFile(subFS, cleanPath+".gz"); err == nil {
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
				w.Header().Set("Content-Encoding", "gzip")
				_, _ = w.Write(gzBytes)
				return
			}
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		}
		fileServer.ServeHTTP(w, r)
	})

	srv := &http.Server{
		Handler:      mux,
		ReadTimeout:  60 * time.Second,
		WriteTimeout: 120 * time.Second,
	}

	go func() {
		<-ctx.Done()
		shutCtx, shutCancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer shutCancel()
		_ = srv.Shutdown(shutCtx)
	}()

	if !*noOpenFlag {
		go func() {
			time.Sleep(150 * time.Millisecond)
			openAppWindow(url)
		}()
	} else {
		fmt.Printf("DeFacto Etiket çalışıyor: %s\n", url)
	}

	if err := srv.Serve(ln); err != nil && err != http.ErrServerClosed {
		panic(err)
	}
}
