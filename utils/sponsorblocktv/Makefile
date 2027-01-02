# SPDX-License-Identifier: GPL-3.0-or-later
# Author: Khải Phan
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
PKG_RELEASE:=1

PKG_LICENSE:=GPL-3.0-or-later
PKG_LICENSE_FILES:=LICENSE.md
PKG_MAINTAINER:=Khải Phan

PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)
# Architecture-independent manager only; Core binaries are fetched separately.

include $(INCLUDE_DIR)/package.mk

PKG_DEPENDS:=\
	+rpcd +ucode +ucode-mod-fs +ucode-mod-ubus +ca-bundle \
	+ucode-mod-uloop +ucode-mod-uclient +ucode-mod-socket \
	+ucode-mod-struct +ucode-mod-digest +ucode-mod-uci \
	+curl +usign +jsonfilter +flock +coreutils-od +coreutils-timeout

define Package/sponsorblocktv
  SECTION:=utils
  CATEGORY:=Utilities
  SUBMENU:=Multimedia
  TITLE:=SponsorBlockTV playback control service
  URL:=https://github.com/rustwrt/packages
  CONFLICTS:=sponsorblock isponsorblocktv
  DEPENDS:=$(PKG_DEPENDS)
  PKGARCH:=all
endef

define Package/sponsorblocktv/description
  Skips ads and selected segments, mutes ads, restores audio, and controls paired TVs.
  Author (OpenWrt edition): Khải Phan.
endef

define Build/Prepare
	$(INSTALL_DIR) $(PKG_BUILD_DIR)
	$(CP) ./LICENSE.md ./NOTICE.md $(PKG_BUILD_DIR)/
endef

define Build/Compile
	python3 "$(SPONSORBLOCKTV_PACKAGE_DIR)/check-portable-payload.py" ./files
endef

define Package/sponsorblocktv/install
	$(INSTALL_DIR) $(1)/usr/lib/sponsorblocktv $(1)/usr/share/sponsorblocktv
	$(CP) ./files/ucode/lib/. $(1)/usr/lib/sponsorblocktv/

	# Runtime-owned UCI configuration; never overwrite it with a package conffile.
	$(INSTALL_DATA) ./files/sponsorblocktv.config $(1)/usr/share/sponsorblocktv/default.config
	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	printf '%s\n' /etc/config/sponsorblocktv /etc/sponsorblocktv/.uci-upgrade-backup /etc/sponsorblocktv-core-auto-update > $(1)/lib/upgrade/keep.d/sponsorblocktv-config

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) ./files/sponsorblocktv.init $(1)/etc/init.d/sponsorblocktv
	$(INSTALL_BIN) ./files/sponsorblocktv-auto.init $(1)/etc/init.d/sponsorblocktv-auto

	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) ./files/sponsorblocktv-ensure-config $(1)/usr/sbin/sponsorblocktv-ensure-config
	$(INSTALL_BIN) ./files/sponsorblocktv-merge-config $(1)/usr/sbin/sponsorblocktv-merge-config
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-run $(1)/usr/sbin/sponsorblocktv-run
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-write-config $(1)/usr/sbin/sponsorblocktv-write-config
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-authority $(1)/usr/sbin/sponsorblocktv-authority
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-config $(1)/usr/sbin/sponsorblocktv-config
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-backup $(1)/usr/sbin/sponsorblocktv-backup
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-policy $(1)/usr/sbin/sponsorblocktv-policy
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-pair $(1)/usr/sbin/sponsorblocktv-pair
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-channel-check $(1)/usr/sbin/sponsorblocktv-channel-check
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-discover $(1)/usr/sbin/sponsorblocktv-discover
	$(INSTALL_BIN) ./files/core/sponsorblocktv-cast-bridge $(1)/usr/sbin/sponsorblocktv-cast-bridge
	$(INSTALL_BIN) ./files/ucode/sponsorblocktv-watch-page $(1)/usr/sbin/sponsorblocktv-watch-page

	$(INSTALL_BIN) ./files/core/sponsorblocktv-engine $(1)/usr/sbin/sponsorblocktv-engine
	$(INSTALL_BIN) ./files/core/sponsorblocktvctl $(1)/usr/sbin/sponsorblocktvctl
	$(INSTALL_BIN) ./files/core/sponsorblocktv-debug-events $(1)/usr/sbin/sponsorblocktv-debug-events
	$(INSTALL_BIN) ./files/core/sponsorblocktv-command $(1)/usr/sbin/sponsorblocktv-command
	$(INSTALL_BIN) ./files/core/sponsorblocktv-core $(1)/usr/sbin/sponsorblocktv-core
	$(INSTALL_BIN) ./files/core/sponsorblocktv-auto-worker $(1)/usr/sbin/sponsorblocktv-auto-worker
	$(INSTALL_BIN) ./files/core/sponsorblocktv-uninstall $(1)/usr/sbin/sponsorblocktv-uninstall
	$(INSTALL_DATA) ./files/core/architectures.json $(1)/usr/share/sponsorblocktv/core-architectures.json
	$(INSTALL_DATA) ./files/core/core-manifest-coverage.uc $(1)/usr/share/sponsorblocktv/core-manifest-coverage.uc
	$(INSTALL_DATA) ./files/core/core-ready.uc $(1)/usr/share/sponsorblocktv/core-ready.uc
	# Dedicated release public key (fingerprint dd28862a9cffb53e), verified
	# against the signed MT7621 canary and the producer repository.
	$(INSTALL_DATA) ./files/core/core-release.pub $(1)/usr/share/sponsorblocktv/core-release.pub
	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files/sponsorblocktv.live $(1)/usr/libexec/rpcd/sponsorblocktv.live
	$(INSTALL_BIN) ./files/sponsorblocktv.backup-file $(1)/usr/libexec/rpcd/sponsorblocktv.backup-file

	$(CP) ./files/sponsorblocktv-categories.json $(1)/usr/share/sponsorblocktv/categories.json

	# Normalize archive permissions even when source comes from a Windows mount.
	find $(1) -type d -exec chmod 0755 {} +
	find $(1) -type f -exec chmod 0644 {} +
	chmod 0755 $(1)/etc/init.d/sponsorblocktv $(1)/etc/init.d/sponsorblocktv-auto $(1)/usr/sbin/sponsorblocktv-* $(1)/usr/sbin/sponsorblocktvctl $(1)/usr/libexec/rpcd/sponsorblocktv.live $(1)/usr/libexec/rpcd/sponsorblocktv.backup-file
	python3 "$(SPONSORBLOCKTV_PACKAGE_DIR)/check-portable-payload.py" "$(1)"
endef

# Executed BEFORE the old package-owned configuration can be pruned.
# Inline: legacy installations do not have the new helper yet.
define Package/sponsorblocktv/preinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
umask 077
cfg=/etc/config/sponsorblocktv
saved=/etc/sponsorblocktv/.uci-upgrade-backup
[ ! -L /etc/config ] || exit 1
if [ -e "$$cfg" ] || [ -L "$$cfg" ]; then
    [ -f "$$cfg" ] && [ ! -L "$$cfg" ] || exit 1
    [ ! -L /etc/sponsorblocktv ] || exit 1
    mkdir -p /etc/sponsorblocktv || exit 1
    if [ -e "$$saved" ] || [ -L "$$saved" ]; then
        [ -f "$$saved" ] && [ ! -L "$$saved" ] || exit 1
        # Do not overwrite an earlier recovery copy if it differs.
        if ! cmp -s "$$cfg" "$$saved"; then
            echo 'SponsorBlockTV: previous configuration backup differs; upgrade stopped to protect both copies' >&2
            exit 1
        fi
    else
        tmp=$$(mktemp /etc/sponsorblocktv/.uci-upgrade.XXXXXX) || exit 1
        if ! cp "$$cfg" "$$tmp" || ! chmod 600 "$$tmp" || ! cmp -s "$$cfg" "$$tmp" || ! ln "$$tmp" "$$saved"; then
            rm -f "$$tmp"
            echo 'SponsorBlockTV: configuration backup failed; upgrade stopped' >&2
            exit 1
        fi
        rm -f "$$tmp"
        # Flush the recovery copy before opkg may remove the original.
        sync || exit 1
    fi
fi
# The APK generated pre-upgrade hook runs before payload replacement; APK
# upgrades do not use the old pre-deinstall hook to capture running state.
# Always clear an earlier marker, including when a user manually stopped
# SponsorBlockTV while leaving UCI autostart enabled. IPK prerm owns its marker.
if { [ "$$1" = upgrade ] || [ "$$2" = upgrade ] || [ "$${PKG_UPGRADE:-0}" = 1 ]; } && [ -f /lib/apk/packages/sponsorblocktv.list ]; then
    was=/var/run/sponsorblocktv-was-running
    [ ! -L "$$was" ] || exit 1
    if [ -e "$$was" ]; then [ -f "$$was" ] && [ "$$(stat -c '%u:%a' "$$was")" = 0:600 ] || exit 1; fi
    rm -f "$$was" || exit 1
    if /etc/init.d/sponsorblocktv running; then
        (umask 077; set -C; : > "$$was") || exit 1
    fi
    was=/var/run/sponsorblocktv-auto-was-running
    [ ! -L "$$was" ] || exit 1
    if [ -e "$$was" ]; then [ -f "$$was" ] && [ "$$(stat -c '%u:%a' "$$was")" = 0:600 ] || exit 1; fi
    rm -f "$$was" || exit 1
    if /etc/init.d/sponsorblocktv-auto running; then
        (umask 077; set -C; : > "$$was") || exit 1
    fi
elif { [ "$$1" = upgrade ] || [ "$$2" = upgrade ] || [ "$${PKG_UPGRADE:-0}" = 1 ]; }; then
    # Preserve IPK prerm evidence. For older IPK releases capture positive
    # updater liveness if preinst runs before old prerm stops it.
    was=/var/run/sponsorblocktv-auto-was-running
    [ ! -L "$$was" ] || exit 1
    if [ -e "$$was" ]; then [ -f "$$was" ] && [ "$$(stat -c '%u:%a' "$$was")" = 0:600 ] || exit 1
    elif /etc/init.d/sponsorblocktv-auto running; then (umask 077; set -C; : > "$$was") || exit 1; fi
fi
exit 0
endef

define Package/sponsorblocktv/postinst
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
/usr/sbin/sponsorblocktv-uninstall reset || exit 1
/usr/sbin/sponsorblocktv-ensure-config || exit 1
# The legacy top-level private module alias is not needed. Remove only
# this exact symlink; the package manager removes its old owned files.
[ ! -L /usr/lib/sponsorblocktv/sponsorblocktv_uclient.so ] ||
    rm -f /usr/lib/sponsorblocktv/sponsorblocktv_uclient.so
/usr/sbin/sponsorblocktv-merge-config || logger -t sponsorblocktv 'Configuration merge skipped; existing configuration retained'
# APK's generated post-upgrade runs default_postinst before this hook;
# IPK sources custom postinst first. The init upgrade guard makes either
# default start a no-op. Restore only a recorded running service after config
# preparation, and leave a manually stopped service and upgrade boot links alone.
if [ "$$1" = upgrade ] || [ "$$2" = upgrade ] || [ "$${PKG_UPGRADE:-0}" = 1 ]; then
    was=/var/run/sponsorblocktv-was-running
    [ ! -L "$$was" ] || exit 1
    if [ -e "$$was" ]; then
        [ -f "$$was" ] && [ "$$(stat -c '%u:%a' "$$was")" = 0:600 ] || exit 1
        if ! /etc/init.d/sponsorblocktv running; then
            PKG_UPGRADE=0 /etc/init.d/sponsorblocktv start || exit 1
            restored=0
            for n in 1 2 3 4 5; do
                if /etc/init.d/sponsorblocktv running; then restored=1; break; fi
                sleep 1
            done
            [ "$$restored" = 1 ] || { echo 'SponsorBlockTV: previously running service did not resume' >&2; exit 1; }
        fi
        rm -f "$$was" || exit 1
    fi
    # Updater liveness is independent of main service and autostart.
    was=/var/run/sponsorblocktv-auto-was-running
    [ ! -L "$$was" ] || exit 1
    if [ -e "$$was" ]; then
        [ -f "$$was" ] && [ "$$(stat -c '%u:%a' "$$was")" = 0:600 ] || exit 1
        if ! /etc/init.d/sponsorblocktv-auto running; then
            PKG_UPGRADE=0 /etc/init.d/sponsorblocktv-auto start || exit 1
            restored=0
            for n in 1 2 3 4 5; do
                if /etc/init.d/sponsorblocktv-auto running; then restored=1; break; fi
                sleep 1
            done
            [ "$$restored" = 1 ] || { echo 'SponsorBlockTV: previously running updater did not resume' >&2; exit 1; }
        fi
        rm -f "$$was" || exit 1
    fi
else
    if [ "$$(uci -q get sponsorblocktv.main.enabled)" = 1 ]; then
        /etc/init.d/sponsorblocktv enable >/dev/null 2>&1 || :
    fi
    /etc/init.d/sponsorblocktv-auto enable >/dev/null 2>&1 || :
fi
[ ! -x /etc/init.d/rpcd ] || /etc/init.d/rpcd reload >/dev/null 2>&1 || :
exit 0
endef

define Package/sponsorblocktv/prerm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
# Record running state before OpenWrt default_prerm stops the service.
# It also disables on uninstall; never issue a duplicate stop/delete.
for was in /var/run/sponsorblocktv-was-running /var/run/sponsorblocktv-auto-was-running; do
    [ ! -L "$$was" ] || exit 1
    if [ -e "$$was" ]; then [ -f "$$was" ] && [ "$$(stat -c '%u:%a' "$$was")" = 0:600 ] || exit 1; fi
    rm -f "$$was" || exit 1
done
if [ "$$1" = upgrade ] || [ "$$2" = upgrade ] || [ "$${PKG_UPGRADE:-0}" = 1 ]; then
    if /etc/init.d/sponsorblocktv running; then (umask 077; set -C; : > /var/run/sponsorblocktv-was-running) || exit 1; fi
    if /etc/init.d/sponsorblocktv-auto running; then (umask 077; set -C; : > /var/run/sponsorblocktv-auto-was-running) || exit 1; fi
elif [ "$$1" = remove ] || [ "$$2" = remove ] || [ "$${pkgname:-}" = sponsorblocktv ]; then
    /usr/sbin/sponsorblocktv-uninstall stage || { echo 'SponsorBlockTV: cannot prepare safe cleanup; data retained'; exit 1; }
fi
exit 0
endef

define Package/sponsorblocktv/postrm
#!/bin/sh
[ -n "$$IPKG_INSTROOT" ] && exit 0
[ "$$1" != upgrade ] && [ "$$2" != upgrade ] && [ "$${PKG_UPGRADE:-0}" != 1 ] || exit 0
worker=/var/run/sponsorblocktv-uninstall/finish
if [ -d /var/run/sponsorblocktv-uninstall ] && [ ! -L /var/run/sponsorblocktv-uninstall ] && [ "$$(stat -c '%u:%a' /var/run/sponsorblocktv-uninstall)" = 0:700 ] &&
   [ -f "$$worker" ] && [ ! -L "$$worker" ] && [ "$$(stat -c '%u:%a' "$$worker")" = 0:700 ]; then
    "$$worker" finish || echo 'SponsorBlockTV: cleanup deferred or protected data retained'
fi
[ ! -x /etc/init.d/rpcd ] || /etc/init.d/rpcd reload >/dev/null 2>&1 || :
exit 0
endef

$(eval $(call BuildPackage,sponsorblocktv))
# OpenWrt 25.12.6 only emits CONFLICTS in IPK control. APK-native
# negative dependencies are added to the final metadata, not the SDK graph.
ifeq ($(CONFIG_USE_APK),y)
  Package/sponsorblocktv/DEPENDS += $(comma) !sponsorblock$(comma) !isponsorblocktv
endif
