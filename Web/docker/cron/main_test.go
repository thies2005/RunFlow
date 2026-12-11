package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestRunRejectsAmbiguousBaseURL(t *testing.T) {
	for _, address := range []string{"http://app:3000/?", "http://app:3000/#"} {
		t.Run(address, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel()
			if err := run(ctx, "reminders", address, ""); err == nil {
				t.Fatal("expected a base URL validation error")
			}
		})
	}
}

func TestRunFeedbackDoesNotForwardCredentialsOnRedirect(t *testing.T) {
	type call struct {
		method, path, authorization, internalSecret string
	}
	calls := make(chan call, 3)
	redirected := make(chan struct{}, 1)
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		redirected <- struct{}{}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer target.Close()
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls <- call{r.Method, r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("x-internal-secret")}
		if r.URL.Path == "/api/internal/process-feedback-queue" {
			http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer app.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- run(ctx, "feedback", app.URL, "fixture-secret") }()

	for _, want := range []call{
		{http.MethodPost, "/api/internal/process-feedback-queue", "", "fixture-secret"},
		{http.MethodPost, "/api/cron/strava-webhooks", "Bearer fixture-secret", ""},
	} {
		select {
		case got := <-calls:
			if got != want {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		case <-ctx.Done():
			t.Fatal("expected a scheduled request")
		}
	}
	cancel()
	if err := <-result; err != nil {
		t.Fatal(err)
	}
	select {
	case <-redirected:
		t.Fatal("the cron client followed a redirect")
	default:
	}
}

func TestRunRemindersCallsRemindersAndIntervalsSync(t *testing.T) {
	type call struct {
		method, path, authorization string
	}
	calls := make(chan call, 4)
	app := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls <- call{r.Method, r.URL.Path, r.Header.Get("Authorization")}
		w.WriteHeader(http.StatusOK)
	}))
	defer app.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- run(ctx, "reminders", app.URL, "fixture-secret") }()

	for _, want := range []call{
		{http.MethodGet, "/api/cron/reminders", "Bearer fixture-secret"},
		{http.MethodPost, "/api/cron/intervals-sync", "Bearer fixture-secret"},
	} {
		select {
		case got := <-calls:
			if got != want {
				t.Fatalf("got %+v, want %+v", got, want)
			}
		case <-ctx.Done():
			t.Fatal("expected a scheduled request")
		}
	}
	cancel()
	if err := <-result; err != nil {
		t.Fatal(err)
	}
}
