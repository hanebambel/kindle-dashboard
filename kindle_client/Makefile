.PHONY: build clean package test

GOTOOLCHAIN ?= go1.19.13
GOOS    ?= linux
GOARCH  ?= arm
GOARM   ?= 7
BIN     := build/kindled

build: clean $(BIN)

$(BIN):
	mkdir -p build
	GOTOOLCHAIN=$(GOTOOLCHAIN) GOOS=$(GOOS) GOARCH=$(GOARCH) GOARM=$(GOARM) CGO_ENABLED=0 \
		go build -ldflags="-s -w" -o $(BIN) ./cmd/kindled

# The setup script, and next to it the folder that belongs into extensions/ on the Kindle. The example config
# has a name of its own, so an update never replaces the real one.
package: build
	mkdir -p build/kindledashboard/bin
	cp kual_extension/config.xml kual_extension/menu.json config.example.conf ../LICENSE build/kindledashboard/
	cp kual_extension/bin/*.sh $(BIN) build/kindledashboard/bin/
	cp "$$(GOTOOLCHAIN=$(GOTOOLCHAIN) go env GOROOT)/LICENSE" build/kindledashboard/LICENSE-Go
	cp setup.sh build/
	cd build && zip -rqX kindledashboard-kindle.zip setup.sh kindledashboard

test:
	GOTOOLCHAIN=$(GOTOOLCHAIN) go test ./...

clean:
	rm -rf build
