// SPDX-License-Identifier: GPL-3.0-or-later
// Uses production config logic with synthetic, never real TV data.
'use strict';
import * as config from '../../utils/sponsorblocktv/files/ucode/lib/config.uc';
function check(x,msg){if(!x)die(msg);}
function expect(p,mode,legacy,msg){check(p.auto_mute_mode===mode && p.mute_ads===legacy,msg);}
expect(config.initial_policy({},{}),'normal','1','default normal');
expect(config.initial_policy({mute_ads:false},{}),'off','0','legacy global off');
expect(config.initial_policy({auto_mute_mode:'aggressive',mute_ads:false},{mute_ads:true}),'normal','1','device legacy overrides global enum');
expect(config.initial_policy({mute_ads:false},{auto_mute_mode:'aggressive',mute_ads:true}),'aggressive','0','explicit enum wins in tier');
let p=config.initial_policy({},{}); config.sync_audio_policy(p,{auto_mute_mode:'aggressive'});
expect(p,'aggressive','0','aggressive projection');
config.sync_audio_policy(p,{mute_ads:'0'}); expect(p,'off','0','legacy off overrides saved aggressive');
config.sync_audio_policy(p,{auto_mute_mode:'normal'}); expect(p,'normal','1','normal restores legacy bool');
config.sync_audio_policy(p,{auto_mute_mode:'inherit',mute_ads:'inherit'}); expect(p,'normal','1','inherit preserves lower tier');
check(!config.valid_policy_value('auto_mute_mode','loud',false),'invalid enum reject');
let rejected=false;try{config.sync_audio_policy(p,{auto_mute_mode:'loud'});}catch(e){rejected=true;}check(rejected,'invalid enum fails closed');
let fixture="sponsorblocktv.main=sponsorblocktv\nsponsorblocktv.main.auto_mute_mode='aggressive'\nsponsorblocktv.tv=device\nsponsorblocktv.tv.screen_id='fixture_screen_123'\nsponsorblocktv.tv.auto_mute_mode='normal'\nsponsorblocktv.tv.mute_ads='0'\n";
let cfg=config.build_config(config.parse_uci_show(fixture));
check(cfg.auto_mute_mode==='aggressive' && cfg.mute_ads===false,'global enum forwarded');
check(cfg.devices[0].auto_mute_mode==='normal' && cfg.devices[0].mute_ads===true,'device enum forwarded');
check(config.validate_runtime_config(cfg,true),'runtime config validation PASS');
check(config.initial_policy({},{}).early_audio_restore==='0','early restore defaults off');
check(config.initial_policy({early_audio_restore:true},{}).early_audio_restore==='1','global early flag');
check(config.initial_policy({early_audio_restore:true},{early_audio_restore:false}).early_audio_restore==='0','device false overrides global');
check(!config.valid_policy_value('early_audio_restore','yes',false),'early flag rejects malformed');
let earlycfg=config.build_config(config.parse_uci_show(fixture+"sponsorblocktv.tv.early_audio_restore='1'\n"));
check(earlycfg.devices[0].early_audio_restore===true,'device early bool forwarded');
check(config.validate_runtime_config(earlycfg,true),'early config valid');
printf('PASS 19 auto mute contract cases\n');
