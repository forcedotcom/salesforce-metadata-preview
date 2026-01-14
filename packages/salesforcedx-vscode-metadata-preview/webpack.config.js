const path = require('path');

/**@type {import('webpack').Configuration}*/
const config = (env, argv) => {
  const isProduction = argv.mode === 'production';

  return {
    target: 'node',
    mode: argv.mode || 'production',
    entry: './src/extension.ts',
    output: {
      path: path.resolve(__dirname, 'dist'),
      filename: 'extension.js',
      libraryTarget: 'commonjs2'
    },
    devtool: isProduction ? false : 'source-map',
    watchOptions: {
      ignored: ['**/node_modules', '**/dist', '**/out']
    },
    externals: {
      vscode: 'commonjs vscode',
      '@salesforce/core': 'commonjs @salesforce/core',
      '@salesforce/source-deploy-retrieve': 'commonjs @salesforce/source-deploy-retrieve'
    },
    resolve: {
      extensions: ['.ts', '.js'],
      alias: {
        '@salesforce/salesforcedx-preview-core': path.resolve(__dirname, '../salesforcedx-preview-core/out/src'),
        '@salesforce/salesforcedx-preview-org-utils': path.resolve(
          __dirname,
          '../salesforcedx-preview-org-utils/out/src'
        ),
        '@salesforce/salesforcedx-metadata-preview-plugins': path.resolve(
          __dirname,
          '../salesforcedx-metadata-preview-plugins/out/src'
        )
      }
    },
    module: {
      rules: [
        {
          test: /\.ts$/,
          include: path.resolve(__dirname, 'src'),
          use: [
            {
              loader: 'ts-loader',
              options: {
                transpileOnly: true
              }
            }
          ]
        }
      ]
    },
    optimization: {
      minimize: isProduction
    }
  };
};

module.exports = config;
