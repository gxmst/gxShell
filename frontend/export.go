// Package frontend supplies trusted print styles to the native HTML exporter.
package frontend

import _ "embed"

//go:embed src/styles/document-page.css
var pageCSS string

//go:embed src/styles/document-export.css
var exportCSS string

func MarkdownExportCSS() string { return pageCSS + "\n" + exportCSS }
