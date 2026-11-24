package middleware

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

type StaticConfig struct {
	SkippedPathPrefixes []string
	Root                string
}

func StaticWithConfig(config StaticConfig) gin.HandlerFunc {
	files := http.FileServer(http.Dir(config.Root))
	return func(c *gin.Context) {
		if SkippedPathPrefixes(c, config.SkippedPathPrefixes...) {
			c.Next()
			return
		}

		files.ServeHTTP(c.Writer, c.Request)
		c.Abort()
	}
}
