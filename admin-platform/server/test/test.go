package test

import (
	"context"
	"net/http"
	"testing"

	"github.com/LyricTian/gin-admin/v10/internal/config"
	"github.com/LyricTian/gin-admin/v10/internal/mods/licensing"
	"github.com/LyricTian/gin-admin/v10/internal/wirex"
	"github.com/gavv/httpexpect/v2"
	"github.com/gin-gonic/gin"
)

const (
	baseAPI = "/api/v1"
)

func tester(t *testing.T) *httpexpect.Expect {
	t.Helper()
	config.MustLoad("")
	config.C.Storage.DB.DSN = ":memory:"
	config.C.Storage.DB.AutoMigrate = true
	config.C.Storage.DB.MaxOpenConns = 1
	config.C.Storage.DB.MaxIdleConns = 1
	config.C.Middleware.Casbin.ModelFile = "../configs/rbac_model.conf"
	ctx := context.Background()
	injector, clean, err := wirex.BuildInjector(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(clean)

	if err := injector.M.Init(ctx); err != nil {
		t.Fatal(err)
	}
	if err := injector.DB.AutoMigrate(&licensing.LicenseEvent{}); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = injector.M.Release(ctx) })

	app := gin.New()
	err = injector.M.RegisterRouters(ctx, app)
	if err != nil {
		t.Fatal(err)
	}

	return httpexpect.WithConfig(httpexpect.Config{
		Client: &http.Client{
			Transport: httpexpect.NewBinder(app),
			Jar:       httpexpect.NewCookieJar(),
		},
		Reporter: httpexpect.NewAssertReporter(t),
		Printers: []httpexpect.Printer{
			httpexpect.NewDebugPrinter(t, true),
		},
	})
}
