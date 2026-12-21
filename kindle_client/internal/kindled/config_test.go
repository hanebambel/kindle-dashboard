package kindled

import (
	"os"
	"path/filepath"
	"testing"
)

func writeConf(t *testing.T, body string) string {
	t.Helper()
	dir := t.TempDir()
	path := filepath.Join(dir, "k.conf")
	if err := os.WriteFile(path, []byte(body), 0644); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestLoadConfigParsesAllFields(t *testing.T) {
	path := writeConf(t,
		"server_url=http://pi:8080\n"+
			"dashboard=morning\n"+
			"device_id=kitchen\n"+
			"poll_interval=60\n",
	)
	c, err := LoadConfig(path)
	if err != nil {
		t.Fatalf("LoadConfig: %v", err)
	}
	if c.ServerURL != "http://pi:8080" || c.Dashboard != "morning" ||
		c.DeviceID != "kitchen" || c.PollInterval != 60 {
		t.Errorf("got %+v", c)
	}
}

func TestLoadConfigTrimsWhitespaceAndIgnoresComments(t *testing.T) {
	path := writeConf(t,
		"# comment\n"+
			"  server_url =  http://pi:8080  \n"+
			"dashboard=m\n"+
			"device_id=k\n"+
			"poll_interval=10\n",
	)
	c, err := LoadConfig(path)
	if err != nil || c.ServerURL != "http://pi:8080" {
		t.Errorf("server_url=%q err=%v", c.ServerURL, err)
	}
}

func TestLoadConfigRequiresAllFields(t *testing.T) {
	path := writeConf(t, "server_url=http://x\n")
	if _, err := LoadConfig(path); err == nil {
		t.Errorf("expected missing-field error")
	}
}

func TestLoadConfigLightLevelDefaultsAndIsChecked(t *testing.T) {
	base := "server_url=http://pi:8080\ndashboard=d\ndevice_id=k\npoll_interval=60\n"
	c, err := LoadConfig(writeConf(t, base))
	if err != nil || c.LightLevel != 10 {
		t.Errorf("default: level=%d err=%v", c.LightLevel, err)
	}
	c, err = LoadConfig(writeConf(t, base+"light_level=24\n"))
	if err != nil || c.LightLevel != 24 {
		t.Errorf("set: level=%d err=%v", c.LightLevel, err)
	}
	for _, bad := range []string{"0", "25", "hell"} {
		if _, err := LoadConfig(writeConf(t, base+"light_level="+bad+"\n")); err == nil {
			t.Errorf("light_level=%s: expected an error", bad)
		}
	}
}

func TestLoadConfigKeepAwakeDefaultsToOnAndIsChecked(t *testing.T) {
	base := "server_url=http://pi:8080\ndashboard=d\ndevice_id=k\npoll_interval=60\n"
	for conf, want := range map[string]bool{"": true, "keep_awake=1\n": true, "keep_awake=0\n": false} {
		c, err := LoadConfig(writeConf(t, base+conf))
		if err != nil || c.KeepAwake != want {
			t.Errorf("%q: keep awake=%v err=%v", conf, c.KeepAwake, err)
		}
	}
	if _, err := LoadConfig(writeConf(t, base+"keep_awake=yes\n")); err == nil {
		t.Errorf("keep_awake=yes: expected an error")
	}
}
