package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

type job struct {
	method string
	path   string
}

func schedule(name string) ([]job, time.Duration) {
	switch name {
	case "reminders":
		return []job{
			{http.MethodGet, "/api/cron/reminders"},
			{http.MethodPost, "/api/cron/intervals-sync"},
		}, 5 * time.Minute
	case "feedback":
		return []job{
			{http.MethodPost, "/api/internal/process-feedback-queue"},
			{http.MethodPost, "/api/cron/strava-webhooks"},
		}, time.Minute
	default:
		return nil, 0
	}
}

func request(ctx context.Context, client *http.Client, baseURL *url.URL, secret string, task job) error {
	var body string
	if task.method == http.MethodPost {
		body = "{}"
	}
	req, err := http.NewRequestWithContext(ctx, task.method, baseURL.JoinPath(task.path).String(), strings.NewReader(body))
	if err != nil {
		return err
	}
	if task.method == http.MethodPost {
		req.Header.Set("Content-Type", "application/json")
	}
	if task.path == "/api/internal/process-feedback-queue" {
		req.Header.Set("x-internal-secret", secret)
	} else {
		req.Header.Set("Authorization", "Bearer "+secret)
	}
	response, err := client.Do(req)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, response.Body)
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d", response.StatusCode)
	}
	return nil
}

func run(ctx context.Context, name, address, secret string) error {
	tasks, interval := schedule(name)
	if len(tasks) == 0 {
		return errors.New("expected reminders or feedback")
	}
	if address == "" {
		address = "http://app:3000"
	}
	baseURL, err := url.Parse(address)
	if err != nil || baseURL.Hostname() == "" || (baseURL.Scheme != "http" && baseURL.Scheme != "https") || baseURL.User != nil || strings.ContainsAny(address, "?#") {
		return errors.New("APP_BASE_URL must be an HTTP(S) base URL without credentials, a query, or a fragment")
	}
	client := &http.Client{
		Timeout: 60 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	for ctx.Err() == nil {
		for _, task := range tasks {
			if err := request(ctx, client, baseURL, secret, task); err != nil && ctx.Err() == nil {
				log.Printf("%s: %v", task.path, err)
			}
		}
		timer := time.NewTimer(interval)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
	return nil
}

func main() {
	if len(os.Args) != 2 {
		log.Fatal("expected one schedule argument")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1], os.Getenv("APP_BASE_URL"), os.Getenv("CRON_SECRET")); err != nil {
		log.Fatal(err)
	}
}
