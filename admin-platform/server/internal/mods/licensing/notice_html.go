package licensing

import (
	"strings"

	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

func sanitizeNoticeBody(input string) (string, string, error) {
	const maxHTMLBytes = 32000
	if len(input) > 48000 {
		return "", "", bad("公告正文格式过长")
	}
	context := &html.Node{Type: html.ElementNode, Data: "div", DataAtom: atom.Div}
	nodes, err := html.ParseFragment(strings.NewReader(input), context)
	if err != nil {
		return "", "", bad("公告正文格式无效")
	}
	clean := &html.Node{Type: html.DocumentNode}
	var plain strings.Builder
	for _, node := range nodes {
		appendNoticeNode(clean, node, &plain)
	}
	text := strings.TrimSpace(plain.String())
	if !boundedText(text, 6000) {
		return "", "", bad("请填写公告正文，最多 6000 字")
	}
	var rich strings.Builder
	if err := html.Render(&rich, clean); err != nil {
		return "", "", bad("公告正文格式无效")
	}
	if rich.Len() > maxHTMLBytes {
		return "", "", bad("公告正文格式过长，请精简正文")
	}
	return text, rich.String(), nil
}

func appendNoticeNode(dest, node *html.Node, plain *strings.Builder) {
	if node.Type == html.TextNode {
		dest.AppendChild(&html.Node{Type: html.TextNode, Data: node.Data})
		plain.WriteString(node.Data)
		return
	}
	if node.Type != html.ElementNode || node.Namespace != "" {
		return
	}
	switch node.DataAtom {
	case atom.Script, atom.Style, atom.Iframe, atom.Object, atom.Embed, atom.Template, atom.Noscript, atom.Noembed, atom.Noframes:
		return
	}
	block := false
	switch node.DataAtom {
	case atom.P, atom.H2, atom.H3, atom.H4, atom.Li, atom.Blockquote, atom.Pre:
		block = true
		fallthrough
	case atom.Strong, atom.B, atom.Em, atom.I, atom.U, atom.S, atom.Strike, atom.Ul, atom.Ol, atom.Code, atom.Br, atom.Hr:
		clean := &html.Node{Type: html.ElementNode, Data: node.Data, DataAtom: node.DataAtom}
		dest.AppendChild(clean)
		dest = clean
	}
	if block && plain.Len() > 0 && plain.String()[plain.Len()-1] != '\n' {
		plain.WriteByte('\n')
	}
	for child := node.FirstChild; child != nil; child = child.NextSibling {
		appendNoticeNode(dest, child, plain)
	}
	if (block || node.DataAtom == atom.Br || node.DataAtom == atom.Hr) &&
		(plain.Len() == 0 || plain.String()[plain.Len()-1] != '\n' || node.DataAtom == atom.Br) {
		plain.WriteByte('\n')
	}
}
