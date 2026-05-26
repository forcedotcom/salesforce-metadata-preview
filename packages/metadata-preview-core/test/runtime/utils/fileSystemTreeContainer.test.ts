import { FileSystemTreeContainer } from '../../../src/runtime/utils/fileSystemTreeContainer';
import { IFileSystem } from '../../../src/sdk';

const createMockFileSystem = (): jest.Mocked<IFileSystem> => ({
  exists: jest.fn(),
  existsSync: jest.fn(),
  isDirectorySync: jest.fn(),
  readDirectory: jest.fn(),
  readDirectorySync: jest.fn(),
  readFile: jest.fn(),
  readFileSync: jest.fn()
});

describe('FileSystemTreeContainer', () => {
  let fileSystem: jest.Mocked<IFileSystem>;

  beforeEach(() => {
    fileSystem = createMockFileSystem();
  });

  describe('exists', () => {
    it('delegates to fileSystem.existsSync', () => {
      fileSystem.existsSync.mockReturnValue(true);
      const tree = new FileSystemTreeContainer(fileSystem);

      expect(tree.exists('/abs/path')).toBe(true);
      expect(fileSystem.existsSync).toHaveBeenCalledWith('/abs/path');
    });

    it('returns false when path does not exist', () => {
      fileSystem.existsSync.mockReturnValue(false);
      const tree = new FileSystemTreeContainer(fileSystem);

      expect(tree.exists('/missing')).toBe(false);
    });
  });

  describe('isDirectory', () => {
    it('delegates to fileSystem.isDirectorySync', () => {
      fileSystem.isDirectorySync.mockReturnValue(true);
      const tree = new FileSystemTreeContainer(fileSystem);

      expect(tree.isDirectory('/abs/dir')).toBe(true);
      expect(fileSystem.isDirectorySync).toHaveBeenCalledWith('/abs/dir');
    });
  });

  describe('readDirectory', () => {
    it('delegates to fileSystem.readDirectorySync', () => {
      fileSystem.readDirectorySync.mockReturnValue(['a.txt', 'b.txt']);
      const tree = new FileSystemTreeContainer(fileSystem);

      expect(tree.readDirectory('/abs/dir')).toEqual(['a.txt', 'b.txt']);
      expect(fileSystem.readDirectorySync).toHaveBeenCalledWith('/abs/dir');
    });
  });

  describe('readFile', () => {
    it('returns Buffer when fileSystem returns Buffer', async () => {
      const buf = Buffer.from('hello');
      fileSystem.readFile.mockResolvedValue(buf);
      const tree = new FileSystemTreeContainer(fileSystem);

      const result = await tree.readFile('/abs/file');
      expect(result).toBe(buf);
      expect(fileSystem.readFile).toHaveBeenCalledWith('/abs/file');
    });

    it('converts string content to Buffer', async () => {
      fileSystem.readFile.mockResolvedValue('hello');
      const tree = new FileSystemTreeContainer(fileSystem);

      const result = await tree.readFile('/abs/file');
      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result.toString()).toBe('hello');
    });
  });

  describe('readFileSync', () => {
    it('returns Buffer when fileSystem returns Buffer', () => {
      const buf = Buffer.from('hello');
      fileSystem.readFileSync.mockReturnValue(buf);
      const tree = new FileSystemTreeContainer(fileSystem);

      const result = tree.readFileSync('/abs/file');
      expect(result).toBe(buf);
    });

    it('converts string content to Buffer', () => {
      fileSystem.readFileSync.mockReturnValue('hello');
      const tree = new FileSystemTreeContainer(fileSystem);

      const result = tree.readFileSync('/abs/file');
      expect(Buffer.isBuffer(result)).toBe(true);
      expect(result.toString()).toBe('hello');
    });
  });

  describe('stream', () => {
    it('returns a Readable stream of file contents', async () => {
      fileSystem.readFileSync.mockReturnValue(Buffer.from('streamed'));
      const tree = new FileSystemTreeContainer(fileSystem);

      const stream = tree.stream('/abs/file');
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(chunk as Buffer);
      }
      expect(Buffer.concat(chunks).toString()).toBe('streamed');
    });
  });

  describe('cwd handling', () => {
    it('prepends cwd to relative paths', () => {
      fileSystem.existsSync.mockReturnValue(true);
      const tree = new FileSystemTreeContainer(fileSystem, '/root');

      tree.exists('subdir/file');

      expect(fileSystem.existsSync).toHaveBeenCalledWith(expect.stringContaining('subdir/file'));
      const calledWith = fileSystem.existsSync.mock.calls[0][0];
      expect(calledWith.startsWith('/root')).toBe(true);
    });

    it('does not prepend cwd when path already starts with cwd', () => {
      fileSystem.existsSync.mockReturnValue(true);
      const tree = new FileSystemTreeContainer(fileSystem, '/root');

      tree.exists('/root/already/absolute');

      expect(fileSystem.existsSync).toHaveBeenCalledWith('/root/already/absolute');
    });
  });
});
