//go:build windows

package main

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"image/png"
	"math"
	"strings"
	"syscall"
	"unsafe"
)

var (
	modWinspool = syscall.NewLazyDLL("winspool.drv")
	modGdi32    = syscall.NewLazyDLL("gdi32.dll")

	procEnumPrintersW       = modWinspool.NewProc("EnumPrintersW")
	procGetDefaultPrinterW  = modWinspool.NewProc("GetDefaultPrinterW")
	procOpenPrinterW        = modWinspool.NewProc("OpenPrinterW")
	procClosePrinter        = modWinspool.NewProc("ClosePrinter")
	procDocumentPropertiesW = modWinspool.NewProc("DocumentPropertiesW")
	procDeviceCapabilitiesW = modWinspool.NewProc("DeviceCapabilitiesW")

	procCreateDCW         = modGdi32.NewProc("CreateDCW")
	procDeleteDC          = modGdi32.NewProc("DeleteDC")
	procGetDeviceCaps     = modGdi32.NewProc("GetDeviceCaps")
	procStartDocW         = modGdi32.NewProc("StartDocW")
	procEndDoc            = modGdi32.NewProc("EndDoc")
	procAbortDoc          = modGdi32.NewProc("AbortDoc")
	procStartPage         = modGdi32.NewProc("StartPage")
	procEndPage           = modGdi32.NewProc("EndPage")
	procSetStretchBltMode = modGdi32.NewProc("SetStretchBltMode")
	procSetBrushOrgEx     = modGdi32.NewProc("SetBrushOrgEx")
	procStretchDIBits     = modGdi32.NewProc("StretchDIBits")
)

const (
	printerEnumLocal       = 0x00000002
	printerEnumConnections = 0x00000004

	dmOutBuffer = 0x00000002
	dmInBuffer  = 0x00000008
	dmCopiesBit = 0x00000100

	dcCopies = 18

	capHorzSize   = 4
	capVertSize   = 6
	capHorzRes    = 8
	capVertRes    = 10
	capLogPixelsX = 88
	capLogPixelsY = 90

	halftone     = 4
	dibRGBColors = 0
	srcCopy      = 0x00CC0020
	biRGB        = 0
)

type printerInfo4W struct {
	PrinterName *uint16
	ServerName  *uint16
	Attributes  uint32
}

type docInfoW struct {
	cbSize       int32
	_pad0        int32
	lpszDocName  *uint16
	lpszOutput   *uint16
	lpszDatatype *uint16
	fwType       uint32
	_pad1        uint32
}

type bitmapInfoHeader struct {
	BiSize          uint32
	BiWidth         int32
	BiHeight        int32
	BiPlanes        uint16
	BiBitCount      uint16
	BiCompression   uint32
	BiSizeImage     uint32
	BiXPelsPerMeter int32
	BiYPelsPerMeter int32
	BiClrUsed       uint32
	BiClrImportant  uint32
}

type PrinterEntry struct {
	Name      string `json:"name"`
	IsDefault bool   `json:"isDefault"`
}

type PrinterCaps struct {
	Name      string `json:"name"`
	DpiX      int    `json:"dpiX"`
	DpiY      int    `json:"dpiY"`
	WidthPx   int    `json:"widthPx"`
	HeightPx  int    `json:"heightPx"`
	WidthMm   int    `json:"widthMm"`
	HeightMm  int    `json:"heightMm"`
	MaxCopies int    `json:"maxCopies"`
}

type DirectPrintJob struct {
	Size        string `json:"size"`
	ProductCode string `json:"productCode"`
	Copies      int    `json:"copies"`
	PngDataUrl  string `json:"pngDataUrl"`
}

type DirectPrintRequest struct {
	PrinterName string           `json:"printerName"`
	WidthMm     float64          `json:"widthMm"`
	HeightMm    float64          `json:"heightMm"`
	FastCopy    bool             `json:"fastCopy"`
	Jobs        []DirectPrintJob `json:"jobs"`
}

func utf16PtrToString(p *uint16) string {
	if p == nil {
		return ""
	}
	slice := unsafe.Slice(p, 1024)
	n := 0
	for n < len(slice) && slice[n] != 0 {
		n++
	}
	return syscall.UTF16ToString(slice[:n])
}

func getDefaultPrinterName() string {
	var n uint32
	_, _, _ = procGetDefaultPrinterW.Call(0, uintptr(unsafe.Pointer(&n)))
	if n == 0 {
		return ""
	}
	buf := make([]uint16, n)
	r, _, _ := procGetDefaultPrinterW.Call(uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&n)))
	if r == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf)
}

func listPrinters() ([]PrinterEntry, error) {
	flags := uintptr(printerEnumLocal | printerEnumConnections)
	var needed, returned uint32
	_, _, _ = procEnumPrintersW.Call(
		flags, 0, 4, 0, 0,
		uintptr(unsafe.Pointer(&needed)),
		uintptr(unsafe.Pointer(&returned)),
	)
	if needed == 0 {
		return []PrinterEntry{}, nil
	}

	buf := make([]byte, needed)
	r, _, err := procEnumPrintersW.Call(
		flags, 0, 4,
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(needed),
		uintptr(unsafe.Pointer(&needed)),
		uintptr(unsafe.Pointer(&returned)),
	)
	if r == 0 {
		return nil, fmt.Errorf("yazıcı listesi alınamadı: %v", err)
	}

	defName := getDefaultPrinterName()
	elemSize := unsafe.Sizeof(printerInfo4W{})
	out := make([]PrinterEntry, 0, returned)
	for i := uint32(0); i < returned; i++ {
		info := (*printerInfo4W)(unsafe.Pointer(&buf[uintptr(i)*elemSize]))
		name := utf16PtrToString(info.PrinterName)
		if name == "" {
			continue
		}
		out = append(out, PrinterEntry{
			Name:      name,
			IsDefault: strings.EqualFold(name, defName),
		})
	}
	return out, nil
}

func getPrinterDevMode(printerName string) ([]byte, error) {
	namePtr, err := syscall.UTF16PtrFromString(printerName)
	if err != nil {
		return nil, err
	}
	var hPrinter uintptr
	r, _, callErr := procOpenPrinterW.Call(
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(&hPrinter)),
		0,
	)
	if r == 0 || hPrinter == 0 {
		return nil, fmt.Errorf("yazıcı açılamadı (%s): %v", printerName, callErr)
	}
	defer procClosePrinter.Call(hPrinter)

	dmSize, _, _ := procDocumentPropertiesW.Call(
		0, hPrinter, uintptr(unsafe.Pointer(namePtr)), 0, 0, 0,
	)
	if int32(dmSize) <= 0 {
		return nil, fmt.Errorf("yazıcı DEVMODE boyutu alınamadı")
	}

	buf := make([]byte, int32(dmSize))
	res, _, _ := procDocumentPropertiesW.Call(
		0, hPrinter, uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(&buf[0])), 0, dmOutBuffer,
	)
	if int32(res) != 1 { // IDOK == 1
		return nil, fmt.Errorf("yazıcı ayarları okunamadı (kod=%d)", int32(res))
	}
	return buf, nil
}

func applyCopiesToDevMode(printerName string, base []byte, copies int) ([]byte, error) {
	buf := make([]byte, len(base))
	copy(buf, base)
	if len(buf) < 92 {
		return buf, nil
	}

	// DEVMODEW offsets: dmFields @ 72 (uint32), dmCopies @ 86 (int16)
	fields := binary.LittleEndian.Uint32(buf[72:76])
	fields |= dmCopiesBit
	binary.LittleEndian.PutUint32(buf[72:76], fields)
	binary.LittleEndian.PutUint16(buf[86:88], uint16(int16(copies)))

	namePtr, err := syscall.UTF16PtrFromString(printerName)
	if err != nil {
		return buf, err
	}
	var hPrinter uintptr
	r, _, _ := procOpenPrinterW.Call(
		uintptr(unsafe.Pointer(namePtr)),
		uintptr(unsafe.Pointer(&hPrinter)),
		0,
	)
	if r != 0 && hPrinter != 0 {
		defer procClosePrinter.Call(hPrinter)
		_, _, _ = procDocumentPropertiesW.Call(
			0, hPrinter, uintptr(unsafe.Pointer(namePtr)),
			uintptr(unsafe.Pointer(&buf[0])),
			uintptr(unsafe.Pointer(&buf[0])),
			dmInBuffer|dmOutBuffer,
		)
	}
	return buf, nil
}

func getPrinterMaxCopies(printerName string) int {
	namePtr, err := syscall.UTF16PtrFromString(printerName)
	if err != nil {
		return 1
	}
	res, _, _ := procDeviceCapabilitiesW.Call(
		uintptr(unsafe.Pointer(namePtr)),
		0,
		dcCopies,
		0,
		0,
	)
	n := int(int32(res))
	if n < 1 {
		return 1
	}
	return n
}

func getPrinterCaps(printerName string) (*PrinterCaps, error) {
	devMode, err := getPrinterDevMode(printerName)
	if err != nil {
		return nil, err
	}
	driverPtr, _ := syscall.UTF16PtrFromString("WINSPOOL")
	devicePtr, _ := syscall.UTF16PtrFromString(printerName)

	hdc, _, callErr := procCreateDCW.Call(
		uintptr(unsafe.Pointer(driverPtr)),
		uintptr(unsafe.Pointer(devicePtr)),
		0,
		uintptr(unsafe.Pointer(&devMode[0])),
	)
	if hdc == 0 {
		return nil, fmt.Errorf("yazıcı DC oluşturulamadı: %v", callErr)
	}
	defer procDeleteDC.Call(hdc)

	getCap := func(idx uintptr) int {
		v, _, _ := procGetDeviceCaps.Call(hdc, idx)
		return int(int32(v))
	}

	return &PrinterCaps{
		Name:      printerName,
		DpiX:      getCap(capLogPixelsX),
		DpiY:      getCap(capLogPixelsY),
		WidthPx:   getCap(capHorzRes),
		HeightPx:  getCap(capVertRes),
		WidthMm:   getCap(capHorzSize),
		HeightMm:  getCap(capVertSize),
		MaxCopies: getPrinterMaxCopies(printerName),
	}, nil
}

func decodePngToBottomUpBGRA(dataUrl string) ([]byte, int, int, error) {
	b64 := dataUrl
	if idx := strings.Index(b64, ","); idx >= 0 {
		b64 = b64[idx+1:]
	}
	raw, err := base64.StdEncoding.DecodeString(b64)
	if err != nil {
		return nil, 0, 0, fmt.Errorf("görsel decode hatası: %w", err)
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, 0, 0, fmt.Errorf("PNG okuma hatası: %w", err)
	}

	bounds := img.Bounds()
	w := bounds.Dx()
	h := bounds.Dy()
	// Bottom-up 32-bit BGRA DIB (universally supported across all Windows thermal & office drivers)
	pixels := make([]byte, w*h*4)
	for y := 0; y < h; y++ {
		dstRow := (h - 1 - y) * w * 4
		for x := 0; x < w; x++ {
			r16, g16, b16, a16 := img.At(bounds.Min.X+x, bounds.Min.Y+y).RGBA()
			r := uint8(r16 >> 8)
			g := uint8(g16 >> 8)
			b := uint8(b16 >> 8)
			a := uint8(a16 >> 8)
			// Composite over pure white and clean near-white background for crisp thermal ribbons
			if a < 255 {
				inv := 255 - int(a)
				r = uint8((int(r)*int(a) + 255*inv) / 255)
				g = uint8((int(g)*int(a) + 255*inv) / 255)
				b = uint8((int(b)*int(a) + 255*inv) / 255)
			}
			if r > 246 && g > 246 && b > 246 {
				r, g, b = 255, 255, 255
			}
			off := dstRow + x*4
			pixels[off+0] = b
			pixels[off+1] = g
			pixels[off+2] = r
			pixels[off+3] = 255
		}
	}
	return pixels, w, h, nil
}

func computeDestRect(hdc uintptr, widthMm, heightMm float64, srcW, srcH int) (int32, int32, int32, int32) {
	getCap := func(idx uintptr) float64 {
		v, _, _ := procGetDeviceCaps.Call(hdc, idx)
		return float64(int32(v))
	}
	pageW := getCap(capHorzRes)
	pageH := getCap(capVertRes)
	dpiX := getCap(capLogPixelsX)
	dpiY := getCap(capLogPixelsY)

	if pageW <= 0 || pageH <= 0 {
		return 0, 0, int32(srcW), int32(srcH)
	}
	if dpiX <= 0 {
		dpiX = 203
	}
	if dpiY <= 0 {
		dpiY = 203
	}

	// Physical target size in printer device pixels
	targetW := (widthMm / 25.4) * dpiX
	targetH := (heightMm / 25.4) * dpiY

	// If printer stock is already ~label size (thermal roll), fit neatly to printable area
	var dstW, dstH float64
	if pageW <= targetW*1.18 && pageH <= targetH*1.18 {
		scale := math.Min(pageW/float64(srcW), pageH/float64(srcH))
		dstW = float64(srcW) * scale
		dstH = float64(srcH) * scale
	} else {
		// Larger sheet (e.g. A4): print at exact physical mm dimensions (clamped if needed)
		scale := math.Min(1.0, math.Min(pageW/targetW, pageH/targetH))
		dstW = targetW * scale
		dstH = targetH * scale
	}

	dstX := math.Max(0, (pageW-dstW)/2.0)
	dstY := math.Max(0, (pageH-dstH)/2.0)
	return int32(math.Round(dstX)), int32(math.Round(dstY)), int32(math.Round(dstW)), int32(math.Round(dstH))
}

func printOneBatch(printerName, docTitle string, devMode []byte, pixels []byte, srcW, srcH int, widthMm, heightMm float64, loopPages int) error {
	driverPtr, _ := syscall.UTF16PtrFromString("WINSPOOL")
	devicePtr, _ := syscall.UTF16PtrFromString(printerName)

	hdc, _, callErr := procCreateDCW.Call(
		uintptr(unsafe.Pointer(driverPtr)),
		uintptr(unsafe.Pointer(devicePtr)),
		0,
		uintptr(unsafe.Pointer(&devMode[0])),
	)
	if hdc == 0 {
		return fmt.Errorf("yazıcı bağlantısı kurulamadı: %v", callErr)
	}
	defer procDeleteDC.Call(hdc)

	titlePtr, _ := syscall.UTF16PtrFromString(docTitle)
	di := docInfoW{
		cbSize:      int32(unsafe.Sizeof(docInfoW{})),
		lpszDocName: titlePtr,
	}

	jobID, _, docErr := procStartDocW.Call(hdc, uintptr(unsafe.Pointer(&di)))
	if int32(jobID) <= 0 {
		return fmt.Errorf("yazdırma işi başlatılamadı: %v", docErr)
	}

	_, _, _ = procSetStretchBltMode.Call(hdc, halftone)
	_, _, _ = procSetBrushOrgEx.Call(hdc, 0, 0, 0)

	dstX, dstY, dstW, dstH := computeDestRect(hdc, widthMm, heightMm, srcW, srcH)

	bmi := bitmapInfoHeader{
		BiSize:        uint32(unsafe.Sizeof(bitmapInfoHeader{})),
		BiWidth:       int32(srcW),
		BiHeight:      int32(srcH), // positive = standard bottom-up DIB
		BiPlanes:      1,
		BiBitCount:    32,
		BiCompression: biRGB,
		BiSizeImage:   uint32(len(pixels)),
	}

	for i := 0; i < loopPages; i++ {
		sp, _, spErr := procStartPage.Call(hdc)
		if int32(sp) <= 0 {
			_, _, _ = procAbortDoc.Call(hdc)
			return fmt.Errorf("sayfa başlatılamadı (%d): %v", i+1, spErr)
		}

		drawn, _, drawErr := procStretchDIBits.Call(
			hdc,
			uintptr(dstX), uintptr(dstY), uintptr(dstW), uintptr(dstH),
			0, 0, uintptr(srcW), uintptr(srcH),
			uintptr(unsafe.Pointer(&pixels[0])),
			uintptr(unsafe.Pointer(&bmi)),
			dibRGBColors,
			srcCopy,
		)
		if int32(drawn) == 0 {
			_, _, _ = procAbortDoc.Call(hdc)
			return fmt.Errorf("etiket çizim hatası: %v", drawErr)
		}

		ep, _, epErr := procEndPage.Call(hdc)
		if int32(ep) <= 0 {
			_, _, _ = procAbortDoc.Call(hdc)
			return fmt.Errorf("sayfa bitirilemedi (%d): %v", i+1, epErr)
		}
	}

	_, _, _ = procEndDoc.Call(hdc)
	return nil
}

func executeDirectPrint(req DirectPrintRequest) (int, int, error) {
	if req.PrinterName == "" {
		return 0, 0, fmt.Errorf("lütfen bir yazıcı seçin")
	}
	if len(req.Jobs) == 0 {
		return 0, 0, fmt.Errorf("yazdırılacak etiket yok")
	}
	if req.WidthMm <= 0 {
		req.WidthMm = 45
	}
	if req.HeightMm <= 0 {
		req.HeightMm = 75
	}

	baseDevMode, err := getPrinterDevMode(req.PrinterName)
	if err != nil {
		return 0, 0, err
	}

	hwMaxCopies := getPrinterMaxCopies(req.PrinterName)
	// Cap hardware batch at 999 per job for maximum thermal driver compatibility
	if hwMaxCopies > 999 {
		hwMaxCopies = 999
	}

	totalPrinted := 0
	spoolPages := 0

	for _, job := range req.Jobs {
		if job.Copies <= 0 {
			continue
		}
		pixels, srcW, srcH, err := decodePngToBottomUpBGRA(job.PngDataUrl)
		if err != nil {
			return totalPrinted, spoolPages, err
		}

		labelTag := job.Size
		if job.ProductCode != "" {
			labelTag = job.ProductCode + " " + job.Size
		}

		if req.FastCopy && hwMaxCopies > 1 {
			remaining := job.Copies
			for remaining > 0 {
				batch := remaining
				if batch > hwMaxCopies {
					batch = hwMaxCopies
				}
				dm, err := applyCopiesToDevMode(req.PrinterName, baseDevMode, batch)
				if err != nil {
					return totalPrinted, spoolPages, err
				}
				title := fmt.Sprintf("DeFacto %s (%d adet)", labelTag, batch)
				if err := printOneBatch(req.PrinterName, title, dm, pixels, srcW, srcH, req.WidthMm, req.HeightMm, 1); err != nil {
					return totalPrinted, spoolPages, err
				}
				totalPrinted += batch
				spoolPages += 1
				remaining -= batch
			}
		} else {
			dm, err := applyCopiesToDevMode(req.PrinterName, baseDevMode, 1)
			if err != nil {
				return totalPrinted, spoolPages, err
			}
			title := fmt.Sprintf("DeFacto %s (%d adet)", labelTag, job.Copies)
			if err := printOneBatch(req.PrinterName, title, dm, pixels, srcW, srcH, req.WidthMm, req.HeightMm, job.Copies); err != nil {
				return totalPrinted, spoolPages, err
			}
			totalPrinted += job.Copies
			spoolPages += job.Copies
		}
	}

	return totalPrinted, spoolPages, nil
}
