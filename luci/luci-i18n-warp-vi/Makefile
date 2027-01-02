# Author: Khải Phan
include $(TOPDIR)/rules.mk

PKG_NAME:=luci-i18n-warp-vi
PKG_VERSION:=0.2.2
PKG_RELEASE:=3
PKG_LICENSE:=MIT
PKGARCH:=all

PKG_BUILD_DEPENDS += luci-base/host

include $(INCLUDE_DIR)/package.mk

# No HIDDEN/DEFAULT LUCI_LANG_vi here: a prompt-less symbol ignores the
# CONFIG_PACKAGE_...=m selection, so make defconfig dropped this package
# in both the APK and IPK tracks and no .ipk was ever built.
define Package/luci-i18n-warp-vi
  SECTION:=luci
  CATEGORY:=LuCI
  SUBMENU:=5. Translations
  TITLE:=Vietnamese translation for Cloudflare WARP
  DEPENDS:=+luci-app-warp +luci-i18n-base-vi
  PKGARCH:=all
endef

define Build/Compile
endef

define Package/luci-i18n-warp-vi/install
	$(INSTALL_DIR) $(1)/usr/lib/lua/luci/i18n
	po2lmo ./po/vi/warp.po $(1)/usr/lib/lua/luci/i18n/warp.vi.lmo
endef

$(eval $(call BuildPackage,luci-i18n-warp-vi))
