const fs = require('node:fs');
const path = require('node:path');
const { withXcodeProject, withEntitlementsPlist, IOSConfig } = require('expo/config-plugins');

module.exports = function withTogetherNative(config) {
  config = withEntitlementsPlist(config, mod => {
    if (process.env.TOGETHER_WITHOUT_APNS === '1') delete mod.modResults['aps-environment'];
    else mod.modResults['aps-environment'] = 'development';
    return mod;
  });
  return withXcodeProject(config, mod => {
    const { projectRoot, platformProjectRoot, projectName } = mod.modRequest;
    const file = 'ReportTogetherActivity.swift';
    fs.copyFileSync(path.join(projectRoot, 'native', 'ios', file), path.join(platformProjectRoot, projectName, file));
    mod.modResults = IOSConfig.XcodeUtils.addBuildSourceFileToGroup({
      filepath: path.join(projectName, file), groupName: projectName, project: mod.modResults,
    });
    return mod;
  });
};
