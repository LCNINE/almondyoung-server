'use client';

import { type ReactElement, useMemo } from 'react';
import {
  type DescriptionBlock,
  type DescriptionContent,
  type ProductImageReference,
  toDescriptionBlocks,
} from '@packages/product-description';
import { parseProductDescription } from './parse-product-description';
import { ProductDescriptionImage } from './product-description-image';
import {
  ProductDescriptionInline,
  ProductDescriptionMarkdown,
} from './product-description-markdown';

const GALLERY_PHOTOS = 3;

export function ProductDescriptionLayout({
  value,
  primaryImageFileId = null,
}: {
  value: string;
  primaryImageFileId?: string | null;
}) {
  const blocks = useMemo(
    () =>
      toDescriptionBlocks(
        value,
        parseProductDescription,
        primaryImageFileId ? { fileId: primaryImageFileId, alt: '' } : null
      ),
    [value, primaryImageFileId]
  );

  if (blocks[0].kind !== 'hero') {
    return (
      <>
        {blocks[0].kind === 'gallery' ? (
          <div className="pd-layout pd-lead">
            <Photos images={blocks[0].images} />
          </div>
        ) : null}
        {blocks.map((block, index) =>
          block.kind === 'plain' ? (
            <ProductDescriptionMarkdown key={index} value={block.markdown} />
          ) : null
        )}
      </>
    );
  }

  return (
    <div className="pd-layout">
      {blocks.map((block, index) => (
        <Block key={index} block={block} />
      ))}
    </div>
  );
}

function Block({ block }: { block: DescriptionBlock }): ReactElement {
  switch (block.kind) {
    case 'hero':
      return (
        <header className="pd-hero">
          <h1>
            <Title title={block.title} emphasis={block.emphasis} />
          </h1>
          {block.hook === null ? null : (
            <blockquote>
              <ProductDescriptionInline value={block.hook} />
            </blockquote>
          )}
          {block.image ? <Photos images={[block.image]} /> : null}
        </header>
      );
    case 'section':
      return (
        <section>
          <Heading value={block.heading} />
          {block.markdown ? (
            <ProductDescriptionMarkdown value={block.markdown} part />
          ) : null}
        </section>
      );
    case 'points':
      return (
        <section>
          <Heading value={block.heading} />
          <ul role="list" className="pd-points">
            {block.items.map((item, index) => (
              <li key={index}>
                <span className="pd-point-title">
                  <ProductDescriptionInline value={item.title} />
                </span>
                {item.text ? (
                  <span className="pd-point-text">
                    <ProductDescriptionInline value={item.text} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      );
    case 'feature':
      return (
        <section className="pd-feature">
          <h3>
            <Title title={block.title} emphasis={block.emphasis} />
          </h3>
          <Content content={block.content} />
        </section>
      );
    case 'steps':
      return (
        <section className="pd-steps">
          <Heading value={block.heading} />
          <Content content={block.content} />
        </section>
      );
    case 'gallery':
      return <Photos images={block.images} />;
    case 'folded':
      return (
        <details className="pd-fold">
          <summary>
            <h2>
              <ProductDescriptionInline value={block.heading} />
            </h2>
          </summary>
          {block.markdown ? (
            <ProductDescriptionMarkdown value={block.markdown} part />
          ) : null}
          {block.questions.map(({ question, answer }, index) => (
            <details key={index} className="pd-question">
              <summary>
                <span>
                  <ProductDescriptionInline value={question} />
                </span>
              </summary>
              <ProductDescriptionMarkdown value={answer} part />
            </details>
          ))}
        </details>
      );
    case 'plain':
      return <ProductDescriptionMarkdown value={block.markdown} part />;
  }
}

function Content({ content }: { content: DescriptionContent[] }) {
  return (
    <>
      {content.map((piece, index) => (
        <Piece key={index} piece={piece} />
      ))}
    </>
  );
}

function Piece({ piece }: { piece: DescriptionContent }): ReactElement {
  switch (piece.kind) {
    case 'text':
      return <ProductDescriptionMarkdown value={piece.markdown} part />;
    case 'evidence':
      return (
        <p className="pd-evidence">
          <ProductDescriptionInline value={piece.markdown} />
        </p>
      );
    case 'photos':
      return <Photos images={piece.images} />;
  }
}

function Heading({ value }: { value: string }) {
  return (
    <h2 className="pd-heading">
      <ProductDescriptionInline value={value} />
    </h2>
  );
}

function Title({
  title,
  emphasis,
}: {
  title: string;
  emphasis: string | null;
}) {
  return (
    <>
      <ProductDescriptionInline value={title} />
      {emphasis === null ? null : (
        <>
          {' '}
          <strong>
            <ProductDescriptionInline value={emphasis} />
          </strong>
        </>
      )}
    </>
  );
}

function Photos({ images }: { images: ProductImageReference[] }) {
  const gallery = images.length >= GALLERY_PHOTOS;

  return (
    <div className={gallery ? 'pd-photos pd-gallery' : 'pd-photos'}>
      {images.map((image, index) => (
        <figure key={index} className="pd-photo">
          <ProductDescriptionImage fileId={image.fileId} alt={image.alt} />
          {gallery && image.alt ? (
            <figcaption aria-hidden="true">{image.alt}</figcaption>
          ) : null}
        </figure>
      ))}
    </div>
  );
}
