//go:build !windows

package main

import "fmt"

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

func listPrinters() ([]PrinterEntry, error) {
	return []PrinterEntry{}, nil
}

func getPrinterCaps(printerName string) (*PrinterCaps, error) {
	return nil, fmt.Errorf("direkt yazdırma sadece Windows'ta aktiftir")
}

func executeDirectPrint(req DirectPrintRequest) (int, int, error) {
	return 0, 0, fmt.Errorf("direkt yazdırma sadece Windows'ta aktiftir")
}
