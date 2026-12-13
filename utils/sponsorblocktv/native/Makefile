# Private watch-page transport; never installs or links libuclient.so.
# SPDX-License-Identifier: ISC
CC ?= cc
CPPFLAGS ?=
CFLAGS ?= -Os
LDFLAGS ?=
LDLIBS ?= -lucode -lubox -ldl
OUT_DIR ?= .

SOURCES := uclient.c uclient-http.c uclient-utils.c ucode.c
HEADERS := uclient.h uclient-backend.h uclient-utils.h
MODULE := $(OUT_DIR)/sponsorblocktv_uclient.so

.PHONY: all clean
all: $(MODULE)

$(MODULE): $(SOURCES) $(HEADERS) module.map
	@mkdir -p "$(OUT_DIR)"
	$(CC) $(CPPFLAGS) $(CFLAGS) -fPIC -std=gnu99 -Wall -Wextra \
		-Wno-unused-parameter -Werror=implicit-function-declaration \
		-shared -Wl,--version-script=module.map -Wl,-z,relro,-z,now \
		$(LDFLAGS) -o "$@" $(SOURCES) $(LDLIBS)

clean:
	rm -f "$(MODULE)"
