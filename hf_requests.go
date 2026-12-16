package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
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

// All of the Following functions are missing a parse Process.
// It can first be implemented when the at the moment paused HF_Space
// restarts

type TextParams struct {
	Message string `json:"message"`
	Model string `json:"model"`
	Search bool `json:"search"`
}

func (hf *HF_Handler) textRequest(params TextParams) (error, string) {
	logf("-> [Text] Sending Request")
	client := &http.Client {
		Timeout: 10,
	}

	json_data, err := json.Marshal(params)
	if err != nil {
		return err, ""
	}

	req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("%s/api/chat", hf.Base_url), bytes.NewBuffer(json_data))
	if err != nil {
		return err, ""
	}

	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return err, ""
	}

	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	logf("-> [Text] Statuscode: %d", resp.StatusCode)
	logf("-> [Test] Done")

	return nil, string(body)
}

type ImageParams struct {
	Prompt string `json:"prompt"`
	Steps int16 `json:"steps"`
	Size int32 `json:"size"`
	Seed int16 `json:"seed"`
}

func (hf *HF_Handler) imageRequest(params ImageParams) (error, string) {
	logf("-> [Image] Sending Request")
	client := &http.Client {
		Timeout: 10,
	}

	json_data, err := json.Marshal(params)
	if err != nil {
		return err, ""
	}

	req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("%s/api/image", hf.Base_url), bytes.NewBuffer(json_data))
	if err != nil {
		return err, ""
	}

	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return err, ""
	}

	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	logf("-> [Image] Statuscode: %d", resp.StatusCode)
	logf("-> [Image] Done")

	return nil, string(body)
}

type VoiceParams struct {
	Text string `json:"text"`
	Language string `json:"language"`
}

func (hf *HF_Handler) voiceRequest(params VoiceParams) (error, string) {
	logf("-> [Voice] Sending Request")
	client := &http.Client {
		Timeout: 10,
	}

	json_data, err := json.Marshal(params)
	if err != nil {
		return err, ""
	}

	req, err := http.NewRequest(http.MethodPost, fmt.Sprintf("%s/api/say", hf.Base_url), bytes.NewBuffer(json_data))
	if err != nil {
		return err, ""
	}

	req.Header.Set("Content-Type", "application/json")

	resp, err := client.Do(req)
	if err != nil {
		return err, ""
	}

	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	logf("-> [Voice] Statuscode: %d", resp.StatusCode)
	logf("-> [Voice] Done")

	return nil, string(body)
}
