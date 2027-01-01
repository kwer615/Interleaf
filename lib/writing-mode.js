// An existing assignment may point to a different provider. Never repurpose a
// key, or send more data to an existing destination without a selection.
const assigned=(config,role)=>!!(config.assignments?.[role]||config.profiles?.[role]?.model);
const separate=config=>['memory','delta','world'].some(role=>assigned(config,role));

export function jointMode(config) {
    if (config.writingMode) return config.writingMode === 'joint';
    return assigned(config,'joint') || !separate(config);
}
export const writerRoles=config=>jointMode(config)?['joint']:['memory','delta'];
export const includesWorld=config=>jointMode(config)
    ? (config.jointWorld ?? (!separate(config) || assigned(config,'world')))
    : assigned(config,'world');

export function selectMode(config,value) {
    if (!['joint','split'].includes(value)) return;
    if (value === 'joint') config.jointWorld ??= !separate(config) || assigned(config,'world');
    config.writingMode=value;
}
export const roleFor=(config,task)=>['author','modules'].includes(task)
    ? (jointMode(config)?'joint':'delta') : task;
