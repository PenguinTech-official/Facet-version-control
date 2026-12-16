/** Sonora, the music player: library, playlists (shared by the main process and the UI). */

export interface Track {
  path: string
  title: string
  artist: string
  album: string
  /** For grouping albums with guest artists ("Various Artists"). */
  albumArtist: string
  track: number
  disc: number
  year: number
  genre: string
  /** Seconds. */
  duration: number
  /** Album art: the track's own path (a picture inside the file), an image file next to it, or '' for none. */
  cover: string
  mtime: number
  size: number
}

export interface Playlist {
  id: string
  name: string
  paths: string[]
}

export interface LibraryState {
  folders: string[]
  tracks: Track[]
  /** Reading new or changed files: how far it got. */
  scanning: { done: number; total: number } | null
}

export const MUSIC_IPC = {
  library: 'music:library',
  /** Sent while scanning and when it ends (LibraryState). */
  changed: 'music:changed',
  rescan: 'music:rescan',
  addFolder: 'music:add-folder',
  removeFolder: 'music:remove-folder',
  /** Tracks for files opened from Windows (read now, not added to the library). */
  read: 'music:read',
  playlists: 'music:playlists',
  savePlaylist: 'music:save-playlist',
  deletePlaylist: 'music:delete-playlist',
  /** The window as a small always-on-top player, or back. */
  mini: 'music:mini'
} as const

/** Played by Chromium as they are; the rest go through FFmpeg (facet-media://stream, mode=audio). */
export const DIRECT_AUDIO = ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'oga', 'opus']
