package main

import (
	"fmt"
	"os"
)

const version = "0.0.1 VERO-AI Backend"

func main() {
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
}
