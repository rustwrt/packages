// Execute actual configuration policy functions in OpenWrt ucode.
'use strict';
import * as config from '../../utils/sponsorblocktv/files/ucode/lib/config.uc';
function require(test,msg){if(!test)die(msg);}
let p={skip_categories:'sponsor,intro'};
config.sync_category_policy(p,{},false);
let plan=config.parse_category_modes(p.segment_category_modes);
require(plan.sponsor=='auto'&&plan.intro=='auto','legacy migration');
let marked=replace(p.segment_category_modes,'intro:auto','intro:mark');
config.sync_category_policy(p,{segment_category_modes:marked},false);
require(p.skip_categories=='sponsor','legacy mirror excludes marks');
require(config.parse_category_modes(p.segment_category_modes).intro=='mark','mark stored');
config.sync_category_policy(p,{skip_categories:'outro'},true);
require(p.skip_categories=='outro'&&config.parse_category_modes(p.segment_category_modes).intro=='mark','legacy editor preserves marks');
require(!config.valid_policy_value('segment_category_modes','sponsor:auto',false),'partial invalid');
require(!config.valid_policy_value('segment_category_modes',replace(marked,'hook:ignore','sponsor:auto'),false),'duplicate invalid');
require(!config.valid_policy_value('segment_category_modes',replace(marked,'intro:mark','intro:bad'),false),'mode invalid');
print('PASS category migration, typed storage, legacy mirror, invalid plans\n');
