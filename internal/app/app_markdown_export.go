package app

import (
	"context"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"gxShell/backend/i18n"
	"gxShell/frontend"
	"gxShell/internal/desktop"

	"golang.org/x/net/html"
)

// The renderer supplies a self-contained document. Only the native dialog
// supplies a destination. Never replace a source file or existing export.
func (a *App) ExportMarkdownHTML(ctx context.Context, fileName, page string) (string, error) {
	name := filepath.Base(strings.ReplaceAll(fileName, "\\", "/"))
	if !isMarkdownPath(name) || strings.ContainsAny(name, ":\x00\r\n") {
		return "", fmt.Errorf("invalid Markdown filename")
	}
	lang := a.uiLanguage()
	page, err := sanitizeMarkdownExport(name, page, lang)
	if err != nil {
		return "", err
	}
	a.nativeDialogMu.Lock()
	defer a.nativeDialogMu.Unlock()
	path, err := desktop.SaveFileDialog(desktop.CallerContext(ctx, a.ctx.Get()), desktop.SaveDialogOptions{
		Title:           i18n.Text(lang, "导出 HTML", "Export HTML"),
		DefaultFilename: strings.TrimSuffix(name, filepath.Ext(name)) + ".html",
		Filters:         []desktop.FileFilter{{DisplayName: "HTML", Pattern: "*.html"}},
	})
	if err != nil || path == "" {
		return "", err
	}
	return writeMarkdownExport(path, page, lang)
}

const maxExportBytes = 64 << 20

var (
	exportImage      = regexp.MustCompile(`^data:image/(png|jpe?g|gif|webp|bmp);base64,[A-Za-z0-9+/]+=*$`)
	exportAppearance = regexp.MustCompile(`^--md-size: ([0-9]{1,2}(?:[.][0-9]+)?)px; --md-leading: ([0-9](?:[.][0-9]+)?);$`)
)

// Rebuild the document from inert content. Never copy the WebView's head,
// stylesheet, raw token bytes, or arbitrary attributes into the saved file.
func sanitizeMarkdownExport(name, page, lang string) (string, error) {
	if len(page) > maxExportBytes || !strings.HasPrefix(page, "<!doctype html>") {
		return "", fmt.Errorf("invalid or oversized HTML document")
	}
	var out strings.Builder
	fmt.Fprintf(&out, `<!doctype html><html lang="%s"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width,initial-scale=1"><title>%s</title><style>%s</style></head>`,
		i18n.Text(lang, "zh-CN", "en"), html.EscapeString(name), frontend.MarkdownExportCSS())
	z := html.NewTokenizer(strings.NewReader(page))
	inBody := false
	for out.Len() <= maxExportBytes {
		kind := z.Next()
		if kind == html.ErrorToken {
			if z.Err() != io.EOF || !inBody {
				return "", fmt.Errorf("invalid HTML document")
			}
			break
		}
		if !inBody {
			if kind == html.StartTagToken {
				token := z.Token()
				if token.Data == "body" {
					inBody = true
					out.WriteString(exportBody(token.Attr))
				}
			}
			continue
		}
		if kind == html.TextToken {
			out.WriteString(html.EscapeString(string(z.Text())))
			continue
		}
		if kind != html.StartTagToken && kind != html.SelfClosingTagToken && kind != html.EndTagToken {
			continue
		}
		token := z.Token()
		if token.Data == "body" && kind == html.EndTagToken {
			break
		}
		if exportTagAllowed(token.Data) {
			token.Attr = exportAttributes(token.Data, token.Attr)
			out.WriteString(token.String())
		}
	}
	out.WriteString("</body></html>")
	if out.Len() > maxExportBytes {
		return "", fmt.Errorf("oversized HTML document")
	}
	return out.String(), nil
}

func exportBody(attrs []html.Attribute) string {
	font, style := "sans", ""
	for _, attr := range attrs {
		if attr.Key == "data-md-font" && (attr.Val == "serif" || attr.Val == "mono") {
			font = attr.Val
		}
		if attr.Key == "style" && exportAppearance.MatchString(attr.Val) {
			style = attr.Val
		}
	}
	return fmt.Sprintf(`<body class="markdown-viewer" data-presentation="markdown" data-md-font="%s" style="%s">`, font, style)
}

func exportTagAllowed(tag string) bool {
	switch tag {
	case "article", "section", "div", "span", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
		"a", "img", "input", "blockquote", "pre", "code", "kbd", "samp", "strong", "em", "small", "b", "i", "u",
		"sub", "sup", "del", "ins", "mark", "s", "details", "summary", "ul", "ol", "li", "dl", "dt", "dd",
		"table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption",
		"math", "semantics", "annotation", "mrow", "mo", "mn", "mi", "mtext", "mspace", "msqrt", "mroot",
		"mfrac", "msub", "msup", "msubsup", "mover", "munder", "munderover", "mtable", "mtr", "mtd",
		"mstyle", "mpadded", "mphantom", "menclose", "mmultiscripts", "mprescripts", "none":
		return true
	}
	return false
}

func exportAttributes(tag string, attrs []html.Attribute) []html.Attribute {
	var keep []html.Attribute
	if tag == "input" {
		keep = []html.Attribute{{Key: "type", Val: "checkbox"}, {Key: "disabled"}}
	}
	for _, attr := range attrs {
		switch attr.Key {
		case "class", "id", "title", "alt", "width", "height", "checked", "align", "colspan", "rowspan", "start", "open",
			"display", "mathvariant", "stretchy", "fence", "separator", "accent", "columnalign", "linethickness", "displaystyle", "scriptlevel":
			keep = append(keep, attr)
		case "src":
			if tag == "img" && exportImage.MatchString(attr.Val) {
				keep = append(keep, attr)
			}
		case "href":
			if tag == "a" && safeExportLink(attr.Val) {
				keep = append(keep, attr, html.Attribute{Key: "rel", Val: "noopener noreferrer"})
			}
		}
	}
	return keep
}

func safeExportLink(link string) bool {
	if strings.TrimSpace(link) != link || strings.ContainsAny(link, "\\\r\n\t") {
		return false
	}
	u, err := url.Parse(link)
	if err != nil {
		return false
	}
	switch u.Scheme {
	case "http", "https":
		return u.Host != ""
	case "mailto":
		return u.Opaque != ""
	case "":
		return strings.HasPrefix(link, "#") || (u.Host == "" && !strings.HasPrefix(u.Path, "/") && !strings.ContainsAny(u.Path, ":\\") && isMarkdownPath(u.Path))
	}
	return false
}

func writeMarkdownExport(path, page, lang string) (string, error) {
	if filepath.Ext(path) == "" {
		path += ".html"
	}
	if !strings.EqualFold(filepath.Ext(path), ".html") || strings.Contains(filepath.Base(path), ":") {
		return "", fmt.Errorf("%s", i18n.Text(lang, "请选择 .html 文件。", "Choose an .html file."))
	}
	root, err := os.OpenRoot(filepath.Dir(path))
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := writeNewMarkdownFile(root, filepath.Base(path), []byte(page)); err != nil {
		if os.IsExist(err) {
			return "", fmt.Errorf("%s", i18n.Text(lang, "文件已存在，请选择新的文件名。", "File already exists. Choose a new name."))
		}
		return "", err
	}
	return path, nil
}
