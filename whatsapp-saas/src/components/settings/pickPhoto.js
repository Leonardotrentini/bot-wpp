import { AVATAR_MAX_INPUT_BYTES, resizeAvatarFile } from '../../lib/avatarImage.js'

export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/*'

/** Confere e reduz a foto. Lança erro com texto pronto para a tela. */
export async function readPhoto(file) {
  if (!file.type.startsWith('image/')) throw new Error('Escolha uma imagem JPG, PNG ou WebP.')
  if (file.size > AVATAR_MAX_INPUT_BYTES) throw new Error('A imagem pode ter até 5 MB.')
  try {
    return await resizeAvatarFile(file)
  } catch {
    throw new Error('Não deu para abrir esta imagem. Tente outra.')
  }
}
