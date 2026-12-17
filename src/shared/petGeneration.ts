export interface CreatePetRequest {
  instanceId: string;
  model: string;
  description: string;
  name: string;
}

export interface PetGenerationModel {
  instanceId: string;
  model: string;
  label: string;
  preferred: boolean;
}

export interface PetCreationProgress {
  message: string;
  threadId?: string;
}

export function buildPetImagePrompt(description: string): string {
  return `Create a production-ready animated desktop pet spritesheet.
Character idea: ${description}
Layout is mandatory: exactly 6 equal columns and 3 equal rows, 18 frames total, read left to right. Wide 2:1 image. Every frame contains the SAME character at the SAME scale, centered horizontally and grounded at the same baseline, with generous empty space around it. Keep every pose entirely inside its cell. No frame borders, grid lines, labels, captions, lettering, or watermarks drawn as decorations.
Style: clean 2D pixel art, bold readable silhouette, dark outlines, flat colors, limited consistent palette. Avoid gradients, blur, shadows outside the sprite, and tiny disconnected speckles. Each character must remain readable when reduced to 64 by 64 pixels.
Background: solid pure white (#FFFFFF) throughout the entire sheet, including all gaps between sprites. Never draw a checkerboard. Avoid white outlines so the background can be removed.
Top row, all 6 frames: Idle, gentle breathing and an eye blink.
Middle row, all 6 frames: Working, interacting with a tiny laptop or tool, small changes in paws and expression.
Bottom row, all 6 frames: Completed, a cheerful celebration with a small hop and happy expression.
This is one sprite atlas, not a scene or a collage. Keep character identity and palette consistent across all 18 frames.`;
}
