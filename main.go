package main

import (
	"fmt"
	"os"
//	"os/signal"
//	"syscall"
)

const version = "0.0.1 VERO-AI Backend"

func main() {
	// Graceful Shutdown (Later)
	// ctx, stop := signal.NotifyContext(context.Background, syscall.SIGINT)
	// defer stop()

	// Banner
	fmt.Println("==============================")
	fmt.Println(version)
	fmt.Println("==============================")

	// Logging
	log_path := os.Getenv("VERO_LOG_FILE")
	if err := logInit(log_path); err != nil {
		logf("-> WARN: %v", err)
	}

	logf("-> Application started")

	// Connection Test
	hf_handler := newHF_Handler()

	err, models := hf_handler.getModels()
	if err != nil {
		logf("-> CRITICAL: %v", err)
		return
	}

	for _, line := range models {
		fmt.Println(line)
	}

	logf("-> Text Test (Message: Hello World; Model: VERO-Mini-V4-Expanded; Search: false")
	text_params := TextParams {
		Message: "Hello World",
		Model: "VERO-Mini-V4-Expanded",
		Search: false,
	}
	err, resp := hf_handler.textRequest(text_params)
	logf("Answer: %s", resp)

	// Shutdown
	//
	// <-ctx.Done()
	// logf("-> Shutdown")
	//
	// shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	// defer cancel()
	//
	// Do Shutdown stuff
}
