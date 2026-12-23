/** Equipment an exercise uses: one list for the zod schema and the forms. */
export const EQUIPMENT_TYPES = ["barbell", "dumbbell", "cable", "machine", "bodyweight"] as const;

export type EquipmentType = (typeof EQUIPMENT_TYPES)[number];

/** Label for a stored value ("Barbell"). */
export const equipmentLabel = (type: string): string => type[0].toUpperCase() + type.slice(1);

export const EQUIPMENT_OPTIONS = EQUIPMENT_TYPES.map((type) => ({ value: type, label: equipmentLabel(type) }));
