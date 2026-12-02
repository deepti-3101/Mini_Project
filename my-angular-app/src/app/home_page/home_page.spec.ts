import { ComponentFixture, TestBed } from '@angular/core/testing';
import { afterEach, vi } from 'vitest';

import { HomePage } from './home_page';

describe('HomePage', () => {
  let fixture: ComponentFixture<HomePage>;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  beforeEach(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await TestBed.configureTestingModule({
      imports: [HomePage],
    }).compileComponents();

    fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
  });

  it('should create the page with separate ball and portrait scene hosts', () => {
    fixture.detectChanges();

    const element = fixture.nativeElement as HTMLElement;
    expect(element.querySelector('app-landing-page .scene')).not.toBeNull();
    expect(element.querySelector('.portrait-scene')).not.toBeNull();
  });
});
