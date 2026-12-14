package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"time"
)

type HF_Handler struct {
	Base_url		string
}

type Models_Response struct {
	Models			[]Model		`json:"models"`
}

type Model struct {
	Name			string			`json:"name"`
	ID				string			`json:"id"`
}

func newHF_Handler() *HF_Handler {
	url := os.Getenv("VERO_HF_URL")
	return &HF_Handler {
		Base_url: url,
	}
}

func (hf *HF_Handler) getModels() (error, []string) {
	var models []string
	client := &http.Client {
		Timeout:  10 * time.Second,
	}

	resp, err := client.Get(fmt.Sprintf("%s/api/models", hf.Base_url))
	if err != nil {
		logf("-> [HF_Handler] Request Error %v", err)
		return err, models
	}
	logf("-> [HF_Handler] Received Result")

	defer resp.Body.Close()

	var data Models_Response
	if err := json.NewDecoder(resp.Body).Decode(&data); err != nil {
		logf("-> [HF_Handler] Parse Error: %v", err)
		return err, models
	}

	models = make([]string, 0, len(data.Models))
	for _, m := range data.Models {
		formated := fmt.Sprintf("Name: %s, ID: %s", m.Name, m.ID)
		models =append(models, formated)
	}

	return nil, models
}
