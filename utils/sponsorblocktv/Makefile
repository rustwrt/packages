# SPDX-License-Identifier: GPL-3.0-or-later
#
# SponsorBlockTV for OpenWrt
#
# Package OpenWrt build:
#   Add this repository to feeds.conf as a src-link, then:
#     ./scripts/feeds update -a && ./scripts/feeds install -a
#     make package/sponsorblocktv/compile V=s
#
# src-link example:
#   src-link sponsorblocktv /path/to/rustwrt/packages

SPONSORBLOCKTV_PACKAGE_DIR:=$(dir $(abspath $(lastword $(MAKEFILE_LIST))))
include $(TOPDIR)/rules.mk

PKG_NAME:=sponsorblocktv
PKG_VERSION:=$(strip $(shell cat $(SPONSORBLOCKTV_PACKAGE_DIR)/VERSION))
PKG_RELEASE:=3

PKG_LICENSE:=GPL-3.0-or-later
PKG_LICENSE_FILES:=LICENSE.md
PKG_MAINTAINER:=Khải Phan

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)
SPONSORBLOCKTV_NATIVE_STAGE:=$(PKG_BUILD_DIR)/native-abi
SPONSORBLOCKTV_NATIVE_BUNDLE_DIR?=
# Conditional build-depends: external-Rust archs must not build rust/host
# (it fails: no such target). ARCH is empty during feed scan, so use
# Kconfig arch symbols instead of a make conditional.
PKG_BUILD_DEPENDS:=aarch64:rust/host arm:rust/host i386:rust/host loongarch64:rust/host mips:rust/host mipsel:rust/host powerpc:rust/host powerpc64:rust/host riscv64:rust/host x86_64:rust/host ustream-ssl
PKG_BUILD_PARALLEL:=1
PKG_BUILD_FLAGS:=no-mips16

include $(INCLUDE_DIR)/package.mk
# armeb (XScale BE32) and mips64/mips64el (Malta R2) have no usable
# OpenWrt rust/host target: RUST_ARCH_DEPENDS rejects them at defconfig.
# CI cross-builds the Rust binaries with a pinned nightly + build-std and
# passes SPONSORBLOCKTV_PREBUILT_DIR; the SDK only packages them.
# ARCH is only defined after package.mk, so evaluate this here.
SPONSORBLOCKTV_EXTERNAL_RUST:=$(if $(filter armeb mips64 mips64el,$(ARCH)),1)
SPONSORBLOCKTV_PREBUILT_DIR?=
ifeq ($(SPONSORBLOCKTV_EXTERNAL_RUST),)
include $(TOPDIR)/feeds/packages/lang/rust/rust-package.mk
endif

RUST_PKG_FEATURES:=discovery
RUST_PKG_LOCKED:=1
# Use the target OpenSSL headers/libraries. Never autodetect host OpenSSL while
# cross-compiling. The Rust bridge does not vendor OpenSSL.
CARGO_PKG_CONFIG_VARS+= \
	OPENSSL_NO_VENDOR=1 \
	OPENSSL_STATIC=0 \
	OPENSSL_INCLUDE_DIR=$(STAGING_DIR)/usr/include \
	OPENSSL_LIB_DIR=$(STAGING_DIR)/usr/lib

# The runtime and Cast bridge use Rust. UCI, pairing and discovery retain ucode helpers.
PKG_DEPENDS:=\
	+rpcd +ucode +ucode-mod-fs +ucode-mod-ubus +ca-bundle \
	+ucode-mod-uloop \
	+ucode-mod-uclient \
	+ucode-mod-socket \
	+ucode-mod-struct \
	+ucode-mod-digest \
	+libopenssl +libgcc +libucode +libubox

define Package/sponsorblocktv
  SECTION:=utils
  CATEGORY:=Utilities
  SUBMENU:=Multimedia
  TITLE:=SponsorBlockTV client for YouTube TV clients
  URL:=https://github.com/rustwrt/packages
  CONFLICTS:=sponsorblock isponsorblocktv
  # RUST_ARCH_DEPENDS plus armeb: ARCH is empty during feed scan, so the
# external-Rust architectures must be allowed at Kconfig level instead.
  DEPENDS:=@(aarch64||arm||armeb||i386||loongarch64||mips||mips64||mips64el||mipsel||powerpc||powerpc64||riscv64||x86_64) $(PKG_DEPENDS)
endef

define Package/sponsorblocktv/description
  SponsorBlockTV mutes or skips selected video segments and native YouTube
  advertisements on paired YouTube TV and Cast devices. Managed through UCI (/etc/config/sponsorblocktv) and procd.

  The Lounge runtime and Chromecast bridge are implemented in Rust. Devices are
  paired through the LuCI app or /usr/sbin/sponsorblocktv-pair.
  Author (OpenWrt edition): Khải Phan.
endef

define Package/sponsorblocktv/conffiles
/etc/config/sponsorblocktv
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./LICENSE.md ./NOTICE.md $(PKG_BUILD_DIR)/
	$(INSTALL_DIR) $(PKG_BUILD_DIR)/rust
	$(CP) ./rust/Cargo.toml ./rust/Cargo.lock ./rust/LICENSE $(PKG_BUILD_DIR)/rust/
	$(CP) ./rust/src $(PKG_BUILD_DIR)/rust/
	$(INSTALL_DIR) $(PKG_BUILD_DIR)/native
	$(CP) ./native/. $(PKG_BUILD_DIR)/native/
endef

# The source-only ucode payload is portable; the bridge and HTTP module are not.
define Build/Compile
	python3 "$(SPONSORBLOCKTV_PACKAGE_DIR)/check-portable-payload.py" ./files/ucode/lib
ifeq ($(SPONSORBLOCKTV_EXTERNAL_RUST),)
	$(call Build/Compile/Cargo,rust,--bin sponsorblocktv-cast-bridge --bin sponsorblocktv-engine)
else
	@test -n "$(SPONSORBLOCKTV_PREBUILT_DIR)" || { echo "SPONSORBLOCKTV_PREBUILT_DIR is required on $(ARCH)"; exit 1; }
	$(INSTALL_DIR) $(PKG_INSTALL_DIR)/bin
	$(INSTALL_BIN) $(SPONSORBLOCKTV_PREBUILT_DIR)/sponsorblocktv-cast-bridge $(PKG_INSTALL_DIR)/bin/
	$(INSTALL_BIN) $(SPONSORBLOCKTV_PREBUILT_DIR)/sponsorblocktv-engine $(PKG_INSTALL_DIR)/bin/
endif
	$(MAKE) -C $(PKG_BUILD_DIR)/native \
		CC="$(TARGET_CC)" CPPFLAGS="$(TARGET_CPPFLAGS) -I$(STAGING_DIR)/usr/include" \
		CFLAGS="$(TARGET_CFLAGS)" \
		LDFLAGS="$(TARGET_LDFLAGS) -L$(STAGING_DIR)/usr/lib -Wl,-rpath-link,$(STAGING_DIR)/usr/lib"
	rm -rf "$(SPONSORBLOCKTV_NATIVE_STAGE)"
	python3 "$(SPONSORBLOCKTV_PACKAGE_DIR)/tools/generate-native-manifest.py" \
		--module "$(PKG_BUILD_DIR)/native/sponsorblocktv_uclient.so" \
		--output-root "$(SPONSORBLOCKTV_NATIVE_STAGE)" \
		--package-architecture "$(ARCH_PACKAGES)" \
		--firmware-version "$(VERSION_NUMBER)" \
		--target "$(BOARD)" --subtarget "$(SUBTARGET)" \
		--readelf "$(TARGET_CROSS)readelf"
endef

define Package/sponsorblocktv/install
	$(INSTALL_DIR) $(1)/usr/lib/sponsorblocktv $(1)/usr/share/sponsorblocktv
	$(CP) ./files/ucode/lib/. $(1)/usr/lib/sponsorblocktv/
	python3 "$(SPONSORBLOCKTV_PACKAGE_DIR)/tools/merge-native-bundles.py" \
		--input "$(SPONSORBLOCKTV_NATIVE_STAGE)" \
		$(if $(strip $(SPONSORBLOCKTV_NATIVE_BUNDLE_DIR)),--input "$(SPONSORBLOCKTV_NATIVE_BUNDLE_DIR)") \
		--output "$(1)/usr/lib/sponsorblocktv/abi" \
		--manifest-list "$(1)/usr/share/sponsorblocktv/native-modules.json" \
		--id-list "$(1)/usr/share/sponsorblocktv/native-modules.list" \
		--package-architecture "$(ARCH_PACKAGES)" \
		--readelf "$(TARGET_CROSS)readelf"

	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_CONF) ./files/sponsorblocktv.config $(1)/etc/config/sponsorblocktv
	chmod 0600 $(1)/etc/config/sponsorblocktv

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/sponsorblocktv.init $(1)/etc/init.d/sponsorblocktv

	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) ./files/sponsorblocktv-merge-config $(1)/usr/sbin/sponsorblocktv-merge-config
	$(INSTALL_BIN) ./files/sponsorblocktv-prune-native $(1)/usr/sbin/sponsorblocktv-prune-native
	$(INSTALL_BIN) ./files/sponsorblocktv-select-native $(1)/usr/sbin/sponsorblocktv-select-native
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-run $(1)/usr/sbin/sponsorblocktv-run
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-write-config $(1)/usr/sbin/sponsorblocktv-write-config
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-policy $(1)/usr/sbin/sponsorblocktv-policy
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-pair $(1)/usr/sbin/sponsorblocktv-pair
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-discover $(1)/usr/sbin/sponsorblocktv-discover
	$(INSTALL_BIN) $(PKG_INSTALL_DIR)/bin/sponsorblocktv-cast-bridge $(1)/usr/sbin/sponsorblocktv-cast-bridge
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-watch-page $(1)/usr/sbin/sponsorblocktv-watch-page

	$(INSTALL_BIN) $(PKG_INSTALL_DIR)/bin/sponsorblocktv-engine $(1)/usr/sbin/sponsorblocktv-engine
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files/sponsorblocktv.live $(1)/usr/libexec/rpcd/sponsorblocktv.live

	$(CP) ./files/sponsorblocktv-categories.json $(1)/usr/share/sponsorblocktv/categories.json

	# Normalize archive permissions even when source comes from a Windows mount.
	find $(1) -type d -exec chmod 0755 {} +
	find $(1) -type f -exec chmod 0644 {} +
	chmod 0600 $(1)/etc/config/sponsorblocktv
	chmod 0755 $(1)/etc/init.d/sponsorblocktv $(1)/usr/sbin/sponsorblocktv-* $(1)/usr/libexec/rpcd/sponsorblocktv.live
endef

define Package/sponsorblocktv/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
chmod 600 /etc/config/sponsorblocktv 2>/dev/null || :
/usr/sbin/sponsorblocktv-prune-native || logger -t sponsorblocktv 'Native ABI cleanup failed; package left fail-closed'
# Resolve and load-check the native ABI module on every install/upgrade,
# even when the service stays disabled (enabled '0' on a fresh install),
# so LuCI/deps never discover a broken native selection first.
/usr/sbin/sponsorblocktv-select-native >/dev/null || logger -t sponsorblocktv 'Native ABI selection failed; package left fail-closed'
/usr/sbin/sponsorblocktv-merge-config || logger -t sponsorblocktv 'Configuration merge skipped; existing configuration retained'
/etc/init.d/sponsorblocktv enable >/dev/null 2>&1 || :
if [ -f /var/run/sponsorblocktv-was-running ] || [ "$$(uci -q get sponsorblocktv.main.enabled)" = 1 ]; then
    /etc/init.d/sponsorblocktv start || logger -t sponsorblocktv 'Start after installation failed'
fi
rm -f /var/run/sponsorblocktv-was-running
[ ! -x /etc/init.d/rpcd ] || /etc/init.d/rpcd reload >/dev/null 2>&1 || :
exit 0
endef

define Package/sponsorblocktv/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
if [ "$$1" = upgrade ] && /etc/init.d/sponsorblocktv running; then
    (umask 077; touch /var/run/sponsorblocktv-was-running)
fi
/etc/init.d/sponsorblocktv stop >/dev/null 2>&1 || :
/etc/init.d/sponsorblocktv disable >/dev/null 2>&1 || :
exit 0
endef

$(eval $(call BuildPackage,sponsorblocktv))
